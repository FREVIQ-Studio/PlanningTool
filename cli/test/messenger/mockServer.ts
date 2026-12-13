// 메신저 서버 흉내(시험 전용). 실제 서버(messenger/server, 다른 작업)가 들어오기 전까지 pt를 계약 그대로 시험한다.
//
// 공유 계약(messenger/protocol)에서 만든다:
//   - 경로·메서드·인증·쓰기 여부·AI 능력: ROUTES
//   - 요청 검사: ROUTES[*].params/query/body (실패하면 PT422 reason validation + details.issues 객체)
//   - 응답: 각 응답 스키마로 다시 검사해서 보낸다(형식이 어긋나면 시험이 바로 실패한다)
//   - 멱등: x-pt-request-id·x-pt-input-hash를 computeInputHash로 다시 계산해 대조, 같은 요청이면 200 + duplicate: true
//   - 티켓·명부: Ed25519 SignedBlob(signInput) 검증, jti 재사용 거부, 더 새 명부만 적용, 비활성 사용자 세션 폐기
// 규칙은 설계 6.2(메시지 생성 조건), 10.3·10.4(AI), 11.2(볼 수 없으면 404)의 핵심만 흉내 낸다. 저장은 메모리.
import { createHash, randomBytes, verify, type KeyObject } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { extractShareCodes } from '../../../app/src/lib/shareCode';
import {
  DirectoryClaims, ERROR_CODES, HEADERS, LIMITS, ROUTES, SERVER_FEATURES, SIGN_CONTEXT, TicketClaims, computeInputHash, fileIdFromRequestId, signInput,
  type ErrorCode, type FileMeta, type Message, type RouteDef, type SignedBlob, type User,
} from '../../../messenger/protocol/src/node';

type Json = Record<string, unknown>;
class HttpErr extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly details: Json = {}) { super(message); }
}
const fail = (code: ErrorCode, reason: string, message: string, extra: Json = {}): never => { throw new HttpErr(code, message, { reason, ...extra }); };

interface Member { role: 'owner' | 'member'; joined_at: string; last_read_seq: number }
interface Chan { id: number; kind: 'public' | 'private' | 'dm' | 'group_dm'; name: string | null; topic: string; created_by: string | null; created_at: string; archived_at: string | null; is_default: boolean; last_seq: number; members: Map<string, Member> }
interface Msg { id: number; channel_id: number; seq: number | null; thread_root_id: number | null; user_id: string; body: string; client_msg_id: string; via: { route: 'app' | 'cli' | 'mcp'; agent: string | null }; is_ai: boolean; created_at: string; edited_at: string | null; deleted_at: string | null; file_ids: string[]; reactions: Map<string, Set<string>> }
interface Sess { id: string; uid: string; kind: 'app' | 'cli' | 'mcp'; agent: string | null; reverified_at: number; created_at: number }
interface DirUser extends User { caps: string[]; temp_password: boolean }

export interface MockOptions { cert: string; key: string; aud: string; keys: Record<string, KeyObject>; epoch?: string }

export async function startMockMessenger(o: MockOptions) {
  const now = () => new Date().toISOString();
  const epoch = o.epoch ?? 'mock-epoch-1';
  const st = {
    users: new Map<string, DirUser>(),
    dirIssuedAt: 0,
    sessions: new Map<string, Sess>(),       // 토큰 해시 → 세션
    usedJti: new Set<string>(),
    channels: new Map<number, Chan>(),
    messages: new Map<number, Msg>(),
    files: new Map<string, { meta: FileMeta; bytes: Buffer }>(),
    receipts: new Map<string, { op: string; hash: string; replay: () => Json }>(),
    aiSends: new Map<string, number[]>(),
    aiPerHour: 60 as number,
    statuses: new Map<string, { mode: string; text: string; expires_at: string | null }>(),
    counts: { login: 0, reverify: 0, dmOpen: 0, send: 0, requests: 0, originRejected: 0 },
    hashMismatch: 0,
    /** 비우면 옛 서버 흉내 */
    features: Object.values(SERVER_FEATURES) as string[],
    pins: new Map<number, { by: string; at: string }>(),
    saved: new Map<string, Map<number, string>>(),
    seq: { channel: 0, message: 0, session: 0 },
  };
  const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');

  // 기본 채널 #일반
  const mkChannel = (c: Partial<Chan> & Pick<Chan, 'kind' | 'name'>): Chan => {
    const ch: Chan = { id: ++st.seq.channel, topic: '', created_by: null, created_at: now(), archived_at: null, is_default: false, last_seq: 0, members: new Map(), ...c };
    st.channels.set(ch.id, ch);
    return ch;
  };
  mkChannel({ kind: 'public', name: '일반', is_default: true });

  // ── 보기 ──
  const userView = (u: DirUser): User => ({ id: u.id, display_name: u.display_name, role: u.role, status: u.status, job: u.job, is_ai: u.is_ai, delegate_id: u.delegate_id, deleted: u.deleted });
  const unreadOf = (c: Chan, uid: string) => {
    const m = c.members.get(uid);
    if (!m) return { unread: 0, mention: 0 };
    let unread = 0, mention = 0;
    for (const x of st.messages.values()) {
      if (x.channel_id !== c.id || x.seq === null || x.seq <= m.last_read_seq || x.deleted_at || x.user_id === uid) continue;
      unread++;
      if (c.kind === 'dm' || c.kind === 'group_dm' || mentionsOf(x, c).some((k) => k.target === uid)) mention++;
    }
    return { unread, mention };
  };
  const channelView = (c: Chan, uid: string) => {
    const m = c.members.get(uid);
    const u = unreadOf(c, uid);
    return {
      id: c.id, kind: c.kind, name: c.name, topic: c.topic, created_by: c.created_by, created_at: c.created_at, archived_at: c.archived_at,
      is_default: c.is_default, last_seq: c.last_seq, member_count: c.members.size,
      dm_user_ids: c.kind === 'dm' || c.kind === 'group_dm' ? [...c.members.keys()].sort() : [],
      mode: 'chat', voice_user_ids: [],
      me: m ? { role: m.role, joined_at: m.joined_at, last_read_seq: m.last_read_seq, notify_level: 'all', muted: false, starred: false, unread_count: u.unread, mention_count: u.mention } : null,
    };
  };
  const MENTION = /@\[[^\]]*\]\(([0-9a-f-]{36}|channel|here)\)/g;
  type Mention = { kind: 'user' | 'channel' | 'here'; target: string | null };
  const mentionsOf = (x: Msg, c: Chan): Mention[] => [...x.body.matchAll(MENTION)].flatMap((m): Mention[] => {
    if (m[1] === 'channel' || m[1] === 'here') return [{ kind: m[1], target: null }];
    return c.members.has(m[1]) ? [{ kind: 'user', target: m[1] }] : [];   // 비구성원은 글자로만(설계 6.2 조건 4)
  });
  const msgView = (x: Msg): Message => {
    const c = st.channels.get(x.channel_id)!;
    const replies = [...st.messages.values()].filter((r) => r.thread_root_id === x.id && !r.deleted_at);
    return {
      id: x.id, channel_id: x.channel_id, seq: x.seq, thread_root_id: x.thread_root_id, user_id: x.user_id, kind: 'user',
      body: x.deleted_at ? '' : x.body, client_msg_id: x.client_msg_id, via: x.via, is_ai: x.is_ai, created_at: x.created_at,
      edited_at: x.edited_at, deleted_at: x.deleted_at, reply_count: replies.length, last_reply_at: replies.at(-1)?.created_at ?? null,
      mentions: x.deleted_at ? [] : mentionsOf(x, c),
      files: x.deleted_at ? [] : x.file_ids.map((id) => st.files.get(id)!.meta),
      reactions: [...x.reactions].filter(([, s]) => s.size).map(([emoji, s]) => ({ emoji, count: s.size, user_ids: [...s].sort() })),
      title: null, pinned_at: st.pins.get(x.id)?.at ?? null,
    };
  };

  const pinState = (x: Msg) => ({
    message_id: x.id, channel_id: x.channel_id, pinned: st.pins.has(x.id), pinned_at: st.pins.get(x.id)?.at ?? null,
    pin_count: [...st.pins.keys()].filter((id) => st.messages.get(id)!.channel_id === x.channel_id).length, duplicate: false,
  });

  // ── 권한 ──
  const canSee = (c: Chan, uid: string) => c.members.has(uid) || c.kind === 'public';
  const channelFor = (id: number, uid: string, needMember = true): Chan => {
    const c = st.channels.get(id);
    if (!c || !canSee(c, uid)) fail('PT404', 'not_found', '채널을 찾을 수 없습니다.');   // 볼 수 없으면 없는 것처럼(11.2-4)
    if (needMember && !c!.members.has(uid)) fail('PT403', 'not_member', '채널 구성원이 아닙니다.');
    return c!;
  };
  const messageFor = (id: number, uid: string): Msg => {
    const x = st.messages.get(id);
    if (!x) fail('PT404', 'not_found', '메시지를 찾을 수 없습니다.');
    channelFor(x!.channel_id, uid);
    return x!;
  };

  // ── 명부·티켓 ──
  function verifyBlob(b: SignedBlob, context: string): unknown {
    const key = o.keys[b.kid];
    if (!key) fail('PT401', 'unknown_key', '모르는 키 번호입니다.');
    const ok = verify(null, Buffer.from(signInput(context, b.kid, b.payload), 'utf8'), key!, Buffer.from(b.sig, 'base64url'));
    if (!ok) fail('PT401', context === SIGN_CONTEXT.ticket ? 'ticket_invalid' : 'directory_invalid', '서명이 올바르지 않습니다.');
    return JSON.parse(Buffer.from(b.payload, 'base64url').toString('utf8'));
  }
  function applyDirectory(b: SignedBlob): boolean {
    const d = DirectoryClaims.parse(verifyBlob(b, SIGN_CONTEXT.directory));
    if (d.aud !== o.aud) fail('PT401', 'aud_mismatch', '대상이 다릅니다.');
    if (d.dir_issued_at <= st.dirIssuedAt) return false;
    st.dirIssuedAt = d.dir_issued_at;
    const seen = new Set<string>();
    for (const m of d.members) {
      seen.add(m.id);
      st.users.set(m.id, { id: m.id, display_name: m.display_name, role: m.role, status: m.status, job: m.job, is_ai: m.is_ai, delegate_id: m.delegate_id, deleted: false, caps: m.chat_caps, temp_password: m.temp_password });
    }
    for (const u of st.users.values()) if (!seen.has(u.id)) u.deleted = true;
    // 비활성·삭제·임시 비밀번호는 세션을 모두 폐기한다(설계 5.3)
    for (const [h, s] of st.sessions) {
      const u = st.users.get(s.uid);
      if (!u || u.deleted || u.status !== 'active' || u.temp_password) st.sessions.delete(h);
    }
    return true;
  }
  function checkTicket(b: SignedBlob): string {
    const t = TicketClaims.parse(verifyBlob(b, SIGN_CONTEXT.ticket));
    if (t.aud !== o.aud) fail('PT401', 'aud_mismatch', '대상이 다릅니다.');
    if (t.exp < Date.now() / 1000) fail('PT401', 'ticket_expired', '티켓이 만료되었습니다.');
    if (st.usedJti.has(t.jti)) fail('PT401', 'ticket_reused', '이미 쓴 티켓입니다.');
    st.usedJti.add(t.jti);
    return t.sub;
  }
  const activeUser = (uid: string) => {
    const u = st.users.get(uid);
    if (!u || u.deleted || u.status !== 'active' || u.temp_password) fail('PT401', 'user_inactive', '활성 사용자가 아닙니다.');
    return u!;
  };
  const deadlineMs = (u: DirUser) => (u.is_ai ? 30 : 120) * 60_000;
  const authInfo = (s: Sess, u: DirUser) => ({
    reverify_by: new Date(s.reverified_at + deadlineMs(u)).toISOString(),
    admin_until: !u.is_ai && u.role === 'admin' ? new Date(s.reverified_at + 30 * 60_000).toISOString() : null,
  });

  // ── 처리기 ──
  type Ctx = { uid: string; user: DirUser; sess: Sess; params: Json; query: Json; body: Json; raw: Buffer; headers: IncomingMessage['headers']; requestId: string | null };
  const H: Record<string, (c: Ctx) => Json | { binary: Buffer; type: string; name: string }> = {
    meta: () => ({ server_version: '0.0.0-mock', protocol_version: 1, min_client_version: { app: '0.6.0', pt: '0.5.6' }, epoch, aud: o.aud, limits: { message_body_max: LIMITS.messageBodyMax, file_bytes_max: LIMITS.fileBytesMax, image_side_max: LIMITS.imageSideMax }, features: st.features }),
    'users.list': () => ({ users: [...st.users.values()].map(userView) }),
    'channels.list': ({ uid, query }) => ({
      channels: [...st.channels.values()].filter((c) => (query.scope === 'all' ? canSee(c, uid) : c.members.has(uid)))
        .filter((c) => query.include_dm || !(c.kind === 'dm' || c.kind === 'group_dm'))
        .filter((c) => query.include_archived || !c.archived_at).map((c) => channelView(c, uid)),
    }),
    'channels.get': ({ uid, params }) => ({ channel: channelView(channelFor(params.channel_id as number, uid, false), uid), duplicate: false }),
    'channels.create': ({ uid, user, body }) => {
      if (user.is_ai ? !['admin', 'editor'].includes(st.users.get(user.delegate_id!)?.role ?? '') : !['admin', 'editor'].includes(user.role)) fail('PT403', 'role_required', '채널은 편집자 이상이 만듭니다.', { role: 'editor' });
      const name = String(body.name).normalize('NFC');
      if ([...st.channels.values()].some((c) => c.name === name)) fail('PT409', 'name_taken', '이미 쓰는 이름입니다.');
      const c = mkChannel({ kind: body.kind as 'public', name, topic: String(body.topic ?? ''), created_by: uid });
      c.members.set(uid, { role: user.is_ai ? 'member' : 'owner', joined_at: now(), last_read_seq: 0 });
      for (const id of body.member_ids as string[]) if (st.users.has(id)) c.members.set(id, { role: 'member', joined_at: now(), last_read_seq: 0 });
      return { channel: channelView(c, uid), duplicate: false };
    },
    'channels.join': ({ uid, params }) => {
      const c = channelFor(params.channel_id as number, uid, false);
      if (c.kind !== 'public') fail('PT404', 'not_found', '채널을 찾을 수 없습니다.');
      if (!c.members.has(uid)) c.members.set(uid, { role: 'member', joined_at: now(), last_read_seq: c.last_seq });
      return { channel: channelView(c, uid), duplicate: false };
    },
    'channels.leave': ({ uid, params }) => { const c = channelFor(params.channel_id as number, uid); c.members.delete(uid); return { channel_id: c.id, duplicate: false }; },
    'channels.members': ({ uid, params }) => ({ members: [...channelFor(params.channel_id as number, uid).members].map(([user_id, m]) => ({ user_id, role: m.role, joined_at: m.joined_at })) }),
    'channels.invite': ({ uid, params, body }) => {
      const c = channelFor(params.channel_id as number, uid);
      const added = (body.user_ids as string[]).filter((id) => st.users.has(id) && !c.members.has(id));
      for (const id of added) c.members.set(id, { role: 'member', joined_at: now(), last_read_seq: 0 });
      return { added, duplicate: false };
    },
    'channels.update': ({ uid, user, params, body }) => {
      const c = channelFor(params.channel_id as number, uid);
      if (c.members.get(uid)?.role !== 'owner' && user.role !== 'admin') fail('PT403', 'forbidden', '소유자나 관리자만 바꿉니다.');
      if (body.name !== undefined) c.name = String(body.name);
      if (body.topic !== undefined) c.topic = String(body.topic);
      return { channel: channelView(c, uid), duplicate: false };
    },
    'channels.archive': ({ uid, user, params }) => {
      const c = channelFor(params.channel_id as number, uid);
      if (c.members.get(uid)?.role !== 'owner' && user.role !== 'admin') fail('PT403', 'forbidden', '소유자나 관리자만 보관합니다.');
      c.archived_at ??= now();
      return { channel: channelView(c, uid), duplicate: false };
    },
    'dms.open': ({ uid, user, body }) => {
      st.counts.dmOpen++;
      const ids = [...new Set([uid, ...(body.user_ids as string[])])].sort();
      const existing = [...st.channels.values()].find((c) => (c.kind === 'dm' || c.kind === 'group_dm') && [...c.members.keys()].sort().join() === ids.join());
      if (existing) return { channel: channelView(existing, uid), duplicate: false };
      if (user.is_ai) fail('PT403', 'ai_cannot_open_dm', 'AI 계정은 새 DM을 열 수 없습니다.');
      for (const id of ids) if (!st.users.has(id) || st.users.get(id)!.deleted) fail('PT422', 'dm_target_invalid', 'DM 상대가 올바르지 않습니다.');
      const c = mkChannel({ kind: ids.length > 2 ? 'group_dm' : 'dm', name: null, created_by: uid });
      for (const id of ids) c.members.set(id, { role: 'member', joined_at: now(), last_read_seq: 0 });
      return { channel: channelView(c, uid), duplicate: false };
    },
    'messages.list': ({ uid, params, query }) => {
      const c = channelFor(params.channel_id as number, uid);
      const top = [...st.messages.values()].filter((x) => x.channel_id === c.id && x.seq !== null).sort((a, b) => a.seq! - b.seq!);
      const limit = query.limit as number;
      let sel: Msg[];
      if (query.after_seq !== undefined) sel = top.filter((x) => x.seq! > (query.after_seq as number)).slice(0, limit);
      else if (query.before_seq !== undefined) sel = top.filter((x) => x.seq! < (query.before_seq as number)).slice(-limit);
      else sel = top.slice(-limit);
      return { messages: sel.map(msgView), has_more_before: !!sel.length && top[0] !== sel[0], has_more_after: !!sel.length && top.at(-1) !== sel.at(-1) };
    },
    'messages.send': ({ uid, user, params, body, requestId, headers }) => {
      const c = channelFor(params.channel_id as number, uid);
      if (c.archived_at) fail('PT422', 'channel_archived', '보관된 채널입니다.');
      const text = String(body.body);
      if (user.is_ai && /@\[[^\]]*\]\((channel|here)\)/.test(text)) fail('PT403', 'ai_broadcast_forbidden', 'AI 계정은 @채널·@여기를 쓸 수 없습니다.');
      if (user.is_ai) {
        const t = (st.aiSends.get(uid) ?? []).filter((x) => Date.now() - x < 3_600_000);
        if (t.length >= st.aiPerHour) fail('PT429', 'rate', 'AI 메시지 한도를 넘었습니다.', { retry_at: new Date(t[0] + 3_600_000).toISOString() });
        st.aiSends.set(uid, [...t, Date.now()]);
      }
      const root = body.thread_root_id as number | null;
      if (root !== null) {
        const r = st.messages.get(root);
        if (!r || r.channel_id !== c.id || r.thread_root_id !== null || r.deleted_at) fail('PT422', 'thread_root_invalid', '스레드 뿌리가 올바르지 않습니다.');
      }
      for (const f of body.file_ids as string[]) {
        const file = st.files.get(f);
        if (!file || file.meta.uploaded_by !== uid || file.meta.message_id !== null || file.meta.status !== 'ready') fail('PT422', 'file_not_attachable', '붙일 수 없는 파일입니다.');
      }
      const id = ++st.seq.message;
      if (root === null) c.last_seq++;
      const agent = /agent=([A-Za-z0-9._-]+)/.exec(String(headers['user-agent'] ?? ''))?.[1] ?? null;
      const x: Msg = { id, channel_id: c.id, seq: root === null ? c.last_seq : null, thread_root_id: root, user_id: uid, body: text, client_msg_id: requestId!, via: { route: /via=mcp/.test(String(headers['user-agent'])) ? 'mcp' : 'cli', agent }, is_ai: user.is_ai, created_at: now(), edited_at: null, deleted_at: null, file_ids: body.file_ids as string[], reactions: new Map() };
      st.messages.set(id, x);
      for (const f of x.file_ids) st.files.get(f)!.meta.message_id = id;
      st.counts.send++;
      return { message: msgView(x), duplicate: false };
    },
    'messages.get': ({ uid, params }) => ({ message: msgView(messageFor(params.message_id as number, uid)) }),
    'messages.edit': ({ uid, params, body }) => {
      const x = messageFor(params.message_id as number, uid);
      if (x.user_id !== uid) fail('PT403', 'not_author', '본인 메시지만 고칩니다.');
      if (x.deleted_at) fail('PT404', 'not_found', '삭제된 메시지입니다.');
      x.body = String(body.body); x.edited_at = now();
      return { message: msgView(x), duplicate: false };
    },
    'messages.delete': ({ uid, params }) => {
      const x = messageFor(params.message_id as number, uid);
      if (x.user_id !== uid) fail('PT403', 'not_author', '본인 메시지만 지웁니다.');
      x.deleted_at ??= now(); x.body = '';
      return { id: x.id, channel_id: x.channel_id, seq: x.seq, thread_root_id: x.thread_root_id, deleted_at: x.deleted_at, duplicate: false };
    },
    'messages.replies': ({ uid, params, query }) => {
      const root = messageFor(params.message_id as number, uid);
      const all = [...st.messages.values()].filter((r) => r.thread_root_id === root.id && r.id > ((query.after_id as number) ?? 0)).sort((a, b) => a.id - b.id);
      const sel = all.slice(0, query.limit as number);
      return { root: msgView(root), replies: sel.map(msgView), has_more: all.length > sel.length };
    },
    'threads.subscribe': ({ uid, params }) => threadSub(params.message_id as number, uid, true),
    'threads.unsubscribe': ({ uid, params }) => threadSub(params.message_id as number, uid, false),
    'reactions.add': ({ uid, params, body }) => {
      const x = messageFor(params.message_id as number, uid);
      if (!x.reactions.has(String(body.emoji)) && x.reactions.size >= LIMITS.reactionsPerMessageMax) fail('PT422', 'too_many_reactions', '반응 종류가 너무 많습니다.');
      if (!x.reactions.has(String(body.emoji))) x.reactions.set(String(body.emoji), new Set());
      x.reactions.get(String(body.emoji))!.add(uid);
      return { message_id: x.id, emoji: String(body.emoji), duplicate: false };
    },
    'reactions.remove': ({ uid, params }) => {
      const x = messageFor(params.message_id as number, uid);
      x.reactions.get(String(params.emoji))?.delete(uid);
      return { message_id: x.id, emoji: String(params.emoji), duplicate: false };
    },
    'pins.list': ({ uid, params }) => {
      const c = channelFor(params.channel_id as number, uid);
      const pins = [...st.pins].filter(([id]) => st.messages.get(id)!.channel_id === c.id).reverse();
      return { pins: pins.map(([id, p]) => ({ message: msgView(st.messages.get(id)!), pinned_by: p.by, pinned_at: p.at })), max: LIMITS.pinsPerChannelMax };
    },
    'pins.add': ({ uid, params }) => {
      const x = messageFor(params.message_id as number, uid);
      if (!st.pins.has(x.id)) st.pins.set(x.id, { by: uid, at: now() });
      return pinState(x);
    },
    'pins.remove': ({ uid, params }) => {
      const x = messageFor(params.message_id as number, uid);
      const p = st.pins.get(x.id);
      if (p && p.by !== uid && x.user_id !== uid && st.channels.get(x.channel_id)!.members.get(uid)!.role !== 'owner') fail('PT403', 'unpin_forbidden', '고정을 풀 수 없습니다.');
      st.pins.delete(x.id);
      return pinState(x);
    },
    'saved.list': ({ uid, query }) => ({
      items: [...(st.saved.get(uid) ?? new Map<number, string>())].reverse().flatMap(([id, at]) => {
        const x = st.messages.get(id)!;
        const c = st.channels.get(x.channel_id)!;
        if (!c.members.has(uid) || (!query.include_dm && (c.kind === 'dm' || c.kind === 'group_dm'))) return [];
        return [{ message: msgView(x), channel_name: c.name, channel_kind: c.kind, saved_at: at }];
      }).slice(0, query.limit as number),
      next_cursor: null,
    }),
    'saved.add': ({ uid, params }) => {
      const x = messageFor(params.message_id as number, uid);
      const mine = st.saved.get(uid) ?? new Map<number, string>();
      st.saved.set(uid, mine);
      if (!mine.has(x.id)) mine.set(x.id, now());
      return { message_id: x.id, saved: true, saved_at: mine.get(x.id)!, duplicate: false };
    },
    'saved.remove': ({ uid, params }) => {
      st.saved.get(uid)?.delete(params.message_id as number);
      return { message_id: params.message_id, saved: false, saved_at: null, duplicate: false };
    },
    unread: ({ uid, query }) => ({
      channels: [...st.channels.values()].filter((c) => c.members.has(uid) && (query.include_dm || !(c.kind === 'dm' || c.kind === 'group_dm')))
        .map((c) => { const u = unreadOf(c, uid); return { channel_id: c.id, last_seq: c.last_seq, last_read_seq: c.members.get(uid)!.last_read_seq, unread_count: u.unread, mention_count: u.mention }; }),
    }),
    'status.list': () => ({ statuses: [...st.statuses].map(([user_id, s]) => ({ user_id, ...s, idle: false })), online_user_ids: [...new Set([...st.sessions.values()].map((s) => s.uid))] }),
    'status.set': ({ uid, body }) => {
      const s = { mode: body.mode as string, text: body.text as string, expires_at: body.expires_at as string | null };
      if (s.mode === 'auto' && !s.text) { st.statuses.delete(uid); s.expires_at = null; } else st.statuses.set(uid, s);
      return { status: { user_id: uid, ...s, idle: false }, duplicate: false };
    },
    'channels.mark_read': ({ uid, params, body }) => {
      const c = channelFor(params.channel_id as number, uid);
      const m = c.members.get(uid)!;
      m.last_read_seq = Math.max(m.last_read_seq, Math.min((body.upto_seq as number | undefined) ?? c.last_seq, c.last_seq));
      const u = unreadOf(c, uid);
      return { channel_id: c.id, last_read_seq: m.last_read_seq, unread_count: u.unread, mention_count: u.mention, duplicate: false };
    },
    inbox: ({ uid, query }) => {
      const items = [...st.messages.values()].filter((x) => !x.deleted_at && x.user_id !== uid).flatMap((x) => {
        const c = st.channels.get(x.channel_id)!;
        if (!c.members.has(uid)) return [];
        const dm = c.kind === 'dm' || c.kind === 'group_dm';
        if (dm && !query.include_dm) return [];
        if (x.is_ai && !query.include_ai) return [];
        const kind = dm ? 'dm' : mentionsOf(x, c).some((k) => k.target === uid) ? 'mention' : null;
        if (!kind) return [];
        const a = st.users.get(x.user_id)!;
        return [{ kind, channel_id: c.id, channel_kind: c.kind, channel_name: c.name, message_id: x.id, thread_root_id: x.thread_root_id, author_id: x.user_id, author_name: a.display_name, author_is_ai: a.is_ai, preview: x.body.slice(0, LIMITS.notificationPreviewMax), created_at: x.created_at }];
      }).reverse();
      return { items: items.slice(0, query.limit as number), next_cursor: null };
    },
    search: ({ uid, query }) => {
      const words = String(query.q).toLowerCase().split(/\s+/).filter(Boolean);
      const hits = [...st.messages.values()].filter((x) => {
        const c = st.channels.get(x.channel_id)!;
        if (x.deleted_at || !c.members.has(uid)) return false;                   // 권한은 질의 안에서(11.2-3)
        if ((c.kind === 'dm' || c.kind === 'group_dm') && !query.include_dm) return false;
        if (query.channel_id !== undefined && c.id !== query.channel_id) return false;
        return words.every((w) => x.body.toLowerCase().includes(w));
      }).reverse().slice(0, query.limit as number);
      return { hits: hits.map((x) => { const c = st.channels.get(x.channel_id)!; return { message: msgView(x), channel_name: c.name, channel_kind: c.kind }; }), next_cursor: null };
    },
    'refs.messages': ({ uid, query }) => {
      const refsOf = (x: Msg) => extractShareCodes(x.body).map(({ target: t }) => ({
        kind: t.kind, target: t.kind === 'build' ? t.name : String(t.id), version: 'version' in t ? t.version ?? 0 : 0,
      })).filter((r) => r.kind === query.kind && r.target === query.target);
      const all = [...st.messages.values()].filter((x) => {
        const c = st.channels.get(x.channel_id)!;
        if (x.deleted_at || !c.members.has(uid) || ((c.kind === 'dm' || c.kind === 'group_dm') && !query.include_dm)) return false;
        return refsOf(x).some((r) => query.version === undefined || r.version === query.version);
      }).reverse();
      return {
        hits: all.slice(0, query.limit as number).map((x) => {
          const c = st.channels.get(x.channel_id)!;
          return { message: msgView(x), channel_name: c.name, channel_kind: c.kind, versions: refsOf(x).map((r) => r.version).filter((v) => v > 0) };
        }),
        total: all.length, next_cursor: null,
      };
    },
    'files.upload': ({ uid, headers, raw, requestId }) => {
      const name = decodeURIComponent(String(headers[HEADERS.fileName] ?? ''));
      const sha = createHash('sha256').update(raw).digest('hex');
      if (sha !== headers[HEADERS.fileSha256]) fail('PT422', 'file_hash_mismatch', '파일 해시가 다릅니다.');
      if (raw.length > LIMITS.fileBytesMax) fail('PT422', 'file_too_large', '파일이 너무 큽니다.');
      if (/\.(exe|bat|cmd|ps1|js|vbs|msi|scr|lnk)$/i.test(name)) fail('PT422', 'file_type_blocked', '실행 파일은 올릴 수 없습니다.');
      const id = fileIdFromRequestId(requestId!);
      const meta: FileMeta = { id, name, content_type: String(headers['content-type']), size: raw.length, sha256: sha, width: null, height: null, status: 'ready', uploaded_by: uid, message_id: null, created_at: now() };
      st.files.set(id, { meta, bytes: raw });
      return { file: meta, duplicate: false };
    },
    'files.meta': ({ uid, params }) => ({ file: fileFor(String(params.file_id), uid).meta }),
    'files.get': ({ uid, params }) => { const f = fileFor(String(params.file_id), uid); return { binary: f.bytes, type: f.meta.content_type, name: f.meta.name }; },
    'admin.stats': () => ({ server_version: '0.0.0-mock', uptime_s: 1, connections: { authed: 0, unauthed: 0 }, db_bytes: 1, files_bytes: 0, files_limit_bytes: 50 * 2 ** 30, files_usage_level: 'ok', disk_free_bytes: 2 ** 40, last_backup_at: null, cert_expires_at: null, recent_error_count: 0 }),
  };
  function fileFor(id: string, uid: string) {
    const f = st.files.get(id);
    if (!f) fail('PT404', 'not_found', '파일을 찾을 수 없습니다.');
    if (f!.meta.message_id === null ? f!.meta.uploaded_by !== uid : !canSee(st.channels.get(st.messages.get(f!.meta.message_id)!.channel_id)!, uid) || !st.channels.get(st.messages.get(f!.meta.message_id)!.channel_id)!.members.has(uid)) {
      fail('PT404', 'not_found', '파일을 찾을 수 없습니다.');
    }
    return f!;
  }

  function threadSub(id: number, uid: string, on: boolean) {
    if (messageFor(id, uid).thread_root_id !== null) fail('PT422', 'thread_root_invalid', '스레드 뿌리 메시지가 아닙니다.');
    return { root_id: id, subscribed: on, duplicate: false };
  }

  // ── 경로 표 → 처리 ──
  const routes = Object.values(ROUTES as Record<string, RouteDef>).map((r) => ({
    r, re: new RegExp(`^${r.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`),
  }));

  function zodIssues(e: z.ZodError) { return e.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })); }
  function parse(schema: z.ZodType, v: unknown): Json {
    const p = schema.safeParse(v);
    if (!p.success) throw new HttpErr('PT422', '입력이 올바르지 않습니다.', { reason: 'validation', issues: zodIssues(p.error) });
    return p.data as Json;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    st.counts.requests++;
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    try {
      if (req.headers.origin !== undefined) { st.counts.originRejected++; fail('PT403', 'origin_forbidden', 'Origin 헤더가 있는 요청은 받지 않습니다.'); }
      const url = new URL(req.url ?? '/', 'https://127.0.0.1');
      let hit: { r: RouteDef; m: RegExpExecArray } | null = null;
      for (const x of routes) { const m = x.re.exec(url.pathname); if (m && x.r.method === req.method) { hit = { r: x.r, m }; break; } }
      if (!hit) fail('PT404', 'not_found', '없는 경로입니다.');
      const { r, m } = hit!;
      const rawParams = Object.fromEntries(Object.entries(m.groups ?? {}).map(([k, v]) => [k, decodeURIComponent(v)]));
      const params = parse(r.params, rawParams);
      const query = parse(r.query, Object.fromEntries(url.searchParams));
      let rawBody: unknown = {};
      if (r.body !== 'binary' && raw.length) { try { rawBody = JSON.parse(raw.toString('utf8')); } catch { fail('PT422', 'validation', 'JSON 본문이 아닙니다.'); } }
      const body = r.body === 'binary' ? {} : parse(r.body, rawBody);

      // 인증 전 경로
      if (r.op === 'auth.ticket') {
        const b = body as { ticket: SignedBlob; directory: SignedBlob; client: { kind: 'cli'; agent: string | null } };
        applyDirectory(b.directory);
        const uid = checkTicket(b.ticket);
        const u = activeUser(uid);
        if (u.is_ai && !st.users.get(u.delegate_id ?? '')) fail('PT401', 'user_inactive', '위임자가 없습니다.');
        const token = `fm_sess_${randomBytes(24).toString('base64url')}`;
        const s: Sess = { id: `s${++st.seq.session}`, uid, kind: b.client.kind, agent: b.client.agent, reverified_at: Date.now(), created_at: Date.now() };
        st.sessions.set(tokenHash(token), s);
        const general = [...st.channels.values()].find((c) => c.is_default)!;
        if (!general.members.has(uid)) general.members.set(uid, { role: 'member', joined_at: now(), last_read_seq: 0 });
        st.counts.login++;
        return send(200, (ROUTES.authTicket.response as z.ZodType).parse({ session_token: token, session_id: s.id, user: userView(u), epoch, expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), ...authInfo(s, u) }));
      }
      if (r.auth === 'none') return send(200, (r.response as z.ZodType).parse(H[r.op]({} as Ctx)));

      const auth = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
      if (!auth) fail('PT401', 'session_missing', '세션이 없습니다.');
      const sess = st.sessions.get(tokenHash(auth!));
      if (!sess) fail('PT401', 'session_expired', '세션이 끝났습니다.');
      let user = activeUser(sess!.uid);

      if (r.op === 'auth.reverify') {
        const b = body as { ticket: SignedBlob; directory: SignedBlob };
        const applied = applyDirectory(b.directory);
        if (checkTicket(b.ticket) !== sess!.uid) fail('PT401', 'ticket_invalid', '다른 사용자의 티켓입니다.');
        if (!st.sessions.has(tokenHash(auth!))) fail('PT401', 'session_revoked', '세션이 폐기되었습니다.');
        user = activeUser(sess!.uid);
        sess!.reverified_at = Date.now();
        st.counts.reverify++;
        return send(200, (ROUTES.authReverify.response as z.ZodType).parse({ session_id: sess!.id, user: userView(user), reverified_at: now(), ...authInfo(sess!, user), directory_applied: applied }));
      }
      if (Date.now() - sess!.reverified_at > deadlineMs(user)) fail('PT401', 'reverify_required', '재확인이 필요합니다.');
      if (r.op === 'auth.logout') { st.sessions.delete(tokenHash(auth!)); return send(200, { ok: true }); }
      if (r.auth === 'admin' && (user.is_ai || user.role !== 'admin')) fail('PT403', 'role_required', '관리자만 합니다.', { role: 'admin' });
      if (user.is_ai && r.aiCap && !user.caps.includes(r.aiCap)) fail('PT403', 'capability_missing', `AI 계정에 ${r.aiCap} 능력이 없습니다.`, { capability: r.aiCap });

      let requestId: string | null = null;
      let receiptKey = '';
      if (r.write) {
        requestId = String(req.headers[HEADERS.requestId] ?? '');
        const given = String(req.headers[HEADERS.inputHash] ?? '');
        if (!/^[0-9a-f-]{36}$/i.test(requestId)) fail('PT422', 'validation', 'x-pt-request-id가 필요합니다.');
        const hashBody = r.body === 'binary'
          ? { name: decodeURIComponent(String(req.headers[HEADERS.fileName] ?? '')), content_type: String(req.headers['content-type'] ?? ''), size: raw.length, sha256: String(req.headers[HEADERS.fileSha256] ?? '') }
          : rawBody;
        const want = computeInputHash(r.op, { params, query: {}, body: hashBody });
        if (given !== want) { st.hashMismatch++; fail('PT422', 'validation', 'x-pt-input-hash가 요청과 맞지 않습니다.'); }
        receiptKey = `${sess!.uid}:${requestId.toLowerCase()}`;
        const prev = st.receipts.get(receiptKey);
        if (prev) {
          if (prev.op !== r.op || prev.hash !== want) fail('PT409', 'request_id_reused', '같은 요청 ID로 다른 요청을 보냈습니다.');
          return send(200, (r.response as z.ZodType).parse({ ...prev.replay(), duplicate: true }));
        }
        st.receipts.set(receiptKey, { op: r.op, hash: want, replay: () => ({}) });
      }
      const c: Ctx = { uid: sess!.uid, user, sess: sess!, params, query, body, raw, headers: req.headers, requestId };
      let out: ReturnType<(typeof H)[string]>;
      try { out = H[r.op](c); } catch (e) { if (receiptKey) st.receipts.delete(receiptKey); throw e; }
      // 같은 요청이 다시 오면 결과 대상을 지금 상태로 다시 읽는다(설계 7.6)
      if (receiptKey) {
        const o2 = out as Json;
        st.receipts.get(receiptKey)!.replay = r.op === 'messages.send' ? () => H['messages.get']({ ...c, params: { message_id: (o2.message as Message).id } }) as Json
          : r.op === 'channels.create' || r.op === 'dms.open' ? () => H['channels.get']({ ...c, params: { channel_id: (o2.channel as { id: number }).id } }) as Json
            : () => H[r.op](c) as Json;
      }
      if ('binary' in out) {
        res.writeHead(200, { 'content-type': String(out.type), 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(String(out.name))}`, 'x-content-type-options': 'nosniff' });
        return res.end(out.binary);
      }
      return send(200, (r.response as z.ZodType).parse(out));
    } catch (e) {
      if (e instanceof HttpErr) return send(ERROR_CODES[e.code], { code: e.code, message: e.message, details: e.details });
      return send(500, { code: 'PT500', message: String((e as Error)?.message ?? e), details: { reason: 'internal' } });
    }
  }

  const server = createServer({ cert: o.cert, key: o.key, minVersion: 'TLSv1.2' }, (req, res) => { void handle(req, res); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `https://127.0.0.1:${port}`,
    state: st,
    /** 세션을 서버에서 끝낸다(만료 흉내) */
    dropSessions(uid: string) { for (const [h, s] of st.sessions) if (s.uid === uid) st.sessions.delete(h); },
    sessionsOf(uid: string) { return [...st.sessions.values()].filter((s) => s.uid === uid); },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
