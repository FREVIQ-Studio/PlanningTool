// pt chat … 메신저 (docs/design/messenger-design.md 10.2~10.4)
//
// 권한은 메신저 서버가 판정한다. 아래 cap·human은 안내용이다.
// AI 안전장치(10.3·10.4)는 서버가 기준이고, pt는 보내기 전에 같은 규칙으로 먼저 멈춘다:
//   - AI는 새 DM을 열지 않는다(사람이 먼저 연 DM에서만 쓴다)
//   - AI는 @채널·@여기를 쓰지 않는다
//   - AI 메시지 시간당 60건·하루 300건
//   - 사람 세션의 read·search·inbox는 기본으로 DM을 빼고 --include-dm일 때만 넣는다(실수 방지, 권한 경계 아님)
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, resolve as resolvePath } from 'node:path';
import { z } from 'zod';
import { LIMITS, SERVER_FEATURES, UUID_RE, type ChannelView, type Message, type PresenceStatus, type User } from '../../../messenger/protocol/src/index';
import type { Ctx } from '../core/context';
import { PtError, usage } from '../core/errors';
import { aiSendCheck, aiSendRecord, messenger, type MessengerClient } from '../core/messenger';
import { A, cmd } from '../registry/types';
import { parseShareCode, shareCode } from '../../../app/src/lib/shareCode';

// ── 대상 해석 ──────────────────────────────────────
const nfc = (s: string) => s.normalize('NFC').trim();
const lower = (s: string) => nfc(s).toLocaleLowerCase('ko');

/** MSG-12 또는 12 */
export function messageId(ref: string | number): number {
  const m = /^(?:MSG-)?([1-9]\d{0,15})$/i.exec(String(ref).trim());
  if (!m || !Number.isSafeInteger(Number(m[1]))) throw usage(`메시지 키 형식이 올바르지 않습니다: ${ref} (예: MSG-42 또는 42)`);
  return Number(m[1]);
}

export type TargetRef = { kind: 'channel_id'; id: number } | { kind: 'channel_name'; name: string } | { kind: 'user'; ref: string };

/**
 * 채널: #이름, 이름, 숫자 ID, c:12. 사용자(DM): @이름, @me, UUID.
 * PowerShell에서 #으로 시작하는 낱말은 주석이 되므로 # 없이 이름만 써도 된다.
 */
export function parseTarget(ref: string): TargetRef {
  const r = nfc(ref);
  if (!r) throw usage('대상이 비어 있습니다.');
  if (r.startsWith('@')) {
    const u = r.slice(1).trim();
    if (!u) throw usage('@ 뒤에 사용자 이름이 필요합니다.');
    return { kind: 'user', ref: u };
  }
  if (UUID_RE.test(r)) return { kind: 'user', ref: r };
  const id = /^(?:c:)?([1-9]\d{0,15})$/i.exec(r);
  if (id) return { kind: 'channel_id', id: Number(id[1]) };
  return { kind: 'channel_name', name: r.replace(/^#/, '').trim() };
}

/** 공유 코드 → 언급된 대화 조건. ITEM의 @DOC-…는 어느 문서 기준인지라 조건에 넣지 않는다 */
export function refQuery(code: string): { code: string; query: { kind: 'doc' | 'item' | 'issue' | 'build'; target: string; version?: number } } {
  const t = parseShareCode(code.trim());
  if (!t || t.kind === 'chat' || t.kind === 'msg') throw usage(`공유 코드 형식이 올바르지 않습니다: ${code} (예: DOC-12, DOC-12@v3, ISSUE-5, ITEM-45, BUILD-0.0.3)`);
  if (t.kind === 'build') return { code: shareCode(t), query: { kind: 'build', target: t.name } };
  return { code: shareCode(t), query: { kind: t.kind, target: String(t.id), ...('version' in t && t.version ? { version: t.version } : {}) } };
}

class Resolver {
  private users?: User[];
  private channels?: ChannelView[];
  constructor(readonly ctx: Ctx, readonly m: MessengerClient) {}

  async allUsers(): Promise<User[]> {
    this.users ??= (await this.m.get('userList')).users;
    return this.users;
  }

  async allChannels(): Promise<ChannelView[]> {
    this.channels ??= (await this.m.get('channelList', { query: { scope: 'all', include_dm: true, include_archived: true } })).channels;
    return this.channels;
  }

  async user(ref: string): Promise<User> {
    const r = nfc(ref);
    if (r === 'me') return this.m.me;
    const users = await this.allUsers();
    if (UUID_RE.test(r)) {
      const u = users.find((x) => x.id === r.toLowerCase());
      if (!u) throw new PtError('NOT_FOUND', `메신저 사용자를 찾을 수 없습니다: ${r}`);
      return u;
    }
    const exact = users.filter((u) => !u.deleted && lower(u.display_name) === lower(r));
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) throw new PtError('AMBIGUOUS', `이름이 같은 사용자가 여럿입니다: ${r}. UUID로 지정하세요.`, { details: { candidates: exact.map(brief) } });
    const near = users.filter((u) => !u.deleted && lower(u.display_name).includes(lower(r))).slice(0, 10);
    throw new PtError('NOT_FOUND', `메신저 사용자를 찾을 수 없습니다: ${r}`, { details: { candidates: near.map(brief) } });
  }

  /** 이미 있는 1:1 DM(없으면 null) */
  async dmWith(userId: string): Promise<ChannelView | null> {
    const me = this.m.me.id;
    const want = [me, userId].sort().join(',');
    return (await this.allChannels()).find((c) => c.kind === 'dm' && [...c.dm_user_ids].sort().join(',') === want && c.me) ?? null;
  }

  async channel(ref: string): Promise<ChannelView> {
    const t = parseTarget(ref);
    if (t.kind === 'user') {
      const u = await this.user(t.ref);
      const dm = await this.dmWith(u.id);
      if (!dm) throw new PtError('NOT_FOUND', `${u.display_name}와(과)의 DM이 아직 없습니다.`, { reason: 'dm_not_found' });
      return dm;
    }
    if (t.kind === 'channel_id') return (await this.m.get('channelGet', { params: { channel_id: t.id } })).channel;
    const all = (await this.allChannels()).filter((c) => c.name !== null);
    const hit = all.filter((c) => lower(c.name!) === lower(t.name));
    if (hit.length === 1) return hit[0];
    const near = all.filter((c) => lower(c.name!).includes(lower(t.name))).slice(0, 10).map((c) => ({ id: c.id, name: c.name, kind: c.kind }));
    throw new PtError('NOT_FOUND', `채널을 찾을 수 없습니다: ${t.name}`, { details: { candidates: near } });
  }
}

// ── 상태(자리 비움·방해 금지·한 줄 상태) ────────────────────
/** --for 30m·2h·1d·today·none 또는 --until ISO 시각 → 만료 시각. 아무것도 없으면 undefined(지금 값 그대로) */
export function statusExpiry(a: { for?: string; until?: string }, now = Date.now()): string | null | undefined {
  if (a.for !== undefined && a.until !== undefined) throw usage('--for와 --until 중 하나만 주세요.');
  if (a.until !== undefined) {
    const t = Date.parse(a.until);
    if (Number.isNaN(t)) throw usage(`시각 형식이 올바르지 않습니다: ${a.until} (예: 2026-12-13T18:00:00+09:00)`);
    if (t <= now) throw usage('--until은 지금보다 뒤여야 합니다.');
    return new Date(t).toISOString();
  }
  if (a.for === undefined) return undefined;
  if (a.for === 'none') return null;
  if (a.for === 'today') { const d = new Date(now); d.setHours(24, 0, 0, 0); return d.toISOString(); }
  const m = /^([1-9]\d{0,4})([mhd])$/.exec(a.for);
  if (!m) throw usage(`기간 형식이 올바르지 않습니다: ${a.for} (예: 30m, 2h, 1d, today, none)`);
  return new Date(now + Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd']).toISOString();
}

const noStatus = (user_id: string): PresenceStatus => ({ user_id, mode: 'auto', text: '', expires_at: null, idle: false });
const slimStatus = (s: PresenceStatus, online: boolean) => ({
  presence: !online ? 'offline' : s.mode === 'dnd' ? 'dnd' : s.mode === 'away' || s.idle ? 'away' : 'online',
  mode: s.mode, text: s.text, expires_at: s.expires_at,
});
/** 이 경로들에는 대상별 404가 없다. 404는 상태를 모르는 옛 메신저 서버다 */
async function statusCall<T>(p: Promise<T>): Promise<T> {
  try { return await p; } catch (e) {
    if (e instanceof PtError && e.status === 404) throw new PtError('UNSUPPORTED', '메신저 서버가 상태를 지원하지 않습니다. 서버 업데이트가 필요합니다.', { reason: 'server_outdated' });
    throw e;
  }
}

const brief = (u: User) => ({ id: u.id, display_name: u.display_name, is_ai: u.is_ai });
const isDm = (c: { kind: string }) => c.kind === 'dm' || c.kind === 'group_dm';

/** AI 세션은 사람이 먼저 연(또는 초대한) DM만 구성원으로 있으므로 기본으로 넣는다. 사람은 --include-dm일 때만 */
function includeDm(m: MessengerClient, flag: boolean | undefined): boolean {
  return flag ?? m.isAi;
}

function dmGuard(m: MessengerClient, c: { kind: string; id: number }, flag: boolean | undefined, cli: string) {
  if (isDm(c) && !includeDm(m, flag)) {
    throw new PtError('USAGE', 'DM 내용은 --include-dm을 줄 때만 읽습니다(실수 방지).', {
      reason: 'dm_excluded', next: [{ command: 'chat.read', args: { target: String(c.id), include_dm: true }, cli: `${cli} --include-dm` }],
    });
  }
}

// ── 본문 ──────────────────────────────────────────
const BROADCAST = /@\[[^\]]*\]\((channel|here)\)/;

function readBody(a: { body?: string; body_file?: string }): string | undefined {
  if (a.body !== undefined && a.body_file !== undefined) throw usage('--body와 --body-file 중 하나만 주세요.');
  if (a.body_file !== undefined) return a.body_file === '-' ? readFileSync(0, 'utf8') : readFileSync(a.body_file, 'utf8');
  return a.body;
}

export function checkBody(body: string, isAi: boolean) {
  if (body.length > LIMITS.messageBodyMax) {
    throw new PtError('INVALID', `메시지 본문은 ${LIMITS.messageBodyMax}자까지입니다(지금 ${body.length}자). 긴 글은 파일로 올리세요.`, { reason: 'body_too_long' });
  }
  if (isAi && BROADCAST.test(body)) {
    throw new PtError('FORBIDDEN', 'AI 계정은 @채널·@여기를 쓸 수 없습니다.', { reason: 'ai_broadcast_forbidden' });
  }
}

/** 표시용으로 줄인 메시지: 본문은 그대로 두되 반응·파일은 요약 */
function slim(m: Message) {
  return {
    id: m.id, ref: `MSG-${m.id}`, channel_id: m.channel_id, seq: m.seq, thread_root_id: m.thread_root_id,
    user_id: m.user_id, is_ai: m.is_ai, via: m.via, kind: m.kind, body: m.body, client_msg_id: m.client_msg_id,
    created_at: m.created_at, edited_at: m.edited_at, deleted_at: m.deleted_at,
    reply_count: m.reply_count, last_reply_at: m.last_reply_at, pinned_at: m.pinned_at ?? undefined,
    mentions: m.mentions, files: m.files.map((f) => ({ id: f.id, name: f.name, content_type: f.content_type, size: f.size, status: f.status })),
    reactions: m.reactions.map((r) => ({ emoji: r.emoji, count: r.count })),
  };
}

function slimChannel(c: ChannelView) {
  return {
    id: c.id, kind: c.kind, mode: c.mode, name: c.name, topic: c.topic, archived: c.archived_at !== null, is_default: c.is_default, pin_count: c.pin_count,
    member_count: c.member_count, last_seq: c.last_seq, dm_user_ids: c.dm_user_ids.length ? c.dm_user_ids : undefined,
    joined: c.me !== null, unread_count: c.me?.unread_count, mention_count: c.me?.mention_count, last_read_seq: c.me?.last_read_seq,
  };
}

// ── 파일 ──────────────────────────────────────────
const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.pdf': 'application/pdf', '.zip': 'application/zip', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv',
  '.json': 'application/json', '.log': 'text/plain', '.html': 'text/html', '.svg': 'image/svg+xml',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
/** 서버가 거부하는 실행 파일 확장자(설계 11.4). 마지막과 그 앞 확장자를 모두 본다 */
const BLOCKED_EXT = new Set(['exe', 'msi', 'bat', 'cmd', 'ps1', 'scr', 'lnk', 'js', 'vbs', 'jar', 'com', 'pif', 'hta', 'wsf', 'cpl', 'reg', 'dll', 'msc', 'vbe', 'jse', 'psm1']);

export function blockedName(name: string): boolean {
  const parts = name.toLowerCase().split('.').slice(1);
  return parts.slice(-2).some((x) => BLOCKED_EXT.has(x.trim()));
}

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  await new Promise<void>((res, rej) => createReadStream(path).on('data', (d) => h.update(d)).on('end', () => res()).on('error', rej));
  return h.digest('hex');
}

async function uploadOne(m: MessengerClient, path: string, name?: string, type?: string) {
  let st;
  try { st = statSync(path); } catch { throw usage(`파일을 찾을 수 없습니다: ${path}`); }
  if (!st.isFile()) throw usage(`파일이 아닙니다: ${path}`);
  if (st.size < 1) throw new PtError('INVALID', '빈 파일은 올릴 수 없습니다.');
  if (st.size > LIMITS.fileBytesMax) {
    throw new PtError('INVALID', `파일은 ${LIMITS.fileBytesMax / 1024 / 1024}MB까지입니다. 큰 원본은 NAS·드라이브 링크를 붙이세요.`, { reason: 'file_too_large' });
  }
  // eslint-disable-next-line no-control-regex
  const fileName = (name ?? basename(path)).replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').trim();
  if (!fileName) throw usage('파일 이름이 비어 있습니다.');
  if (blockedName(fileName)) throw new PtError('INVALID', '실행 파일 형식은 올릴 수 없습니다.', { reason: 'file_type_blocked' });
  const meta = { name: fileName, content_type: type ?? MIME[extname(fileName).toLowerCase()] ?? 'application/octet-stream', size: st.size, sha256: await sha256File(path) };
  return m.upload(path, meta);
}

// ── 명령 ──────────────────────────────────────────
const target = A.ref('채널(#이름·이름·ID) 또는 DM 상대(@이름·@me·UUID)');
const channelArg = A.ref('채널(#이름·이름·ID)');
const msgArg = A.ref('메시지(MSG-42 또는 42)');
const includeDmArg = A.bool('DM도 넣는다(사람 세션은 기본 제외)');
const bodyArgs = {
  body: z.string().optional().describe('본문(멘션은 @[이름](uuid) 형식)'),
  body_file: z.string().optional().describe('본문 파일(- 는 표준 입력)'),
};

async function open(ctx: Ctx) {
  const m = await messenger(ctx);
  return { m, r: new Resolver(ctx, m) };
}

export const chatCommands = [
  cmd({
    name: 'chat.status', summary: '메신저 연결·세션 상태(서버 버전, 내 계정, 재확인 기한)', risk: 'R', human: 'member',
    args: z.object({}),
    async run(ctx) {
      const m = await messenger(ctx);
      const meta = await m.meta();
      const s = m.current!;
      return {
        data: {
          server: { version: meta.server_version, protocol_version: meta.protocol_version, min_client_version: meta.min_client_version, epoch: meta.epoch, features: meta.features },
          endpoint: { urls: m.endpoint.urls, tls_mode: m.endpoint.tls.mode, updated_at: m.endpoint.updated_at },
          session: { session_id: s.session_id, user: brief(s.user), role: s.user.role, reverified_at: new Date(s.reverified_at).toISOString(), reverify_by: s.reverify_by, admin_until: s.admin_until },
        },
      };
    },
  }),
  cmd({
    name: 'chat.user.list', summary: '메신저 구성원(명부) 목록', risk: 'R', human: 'member',
    args: z.object({ include_deleted: A.bool('삭제된 사용자도') }),
    async run(ctx, a) {
      const { r } = await open(ctx);
      const users = (await r.allUsers()).filter((u) => a.include_deleted || !u.deleted);
      return { data: users.map((u) => ({ ...brief(u), role: u.role, status: u.status, job: u.job, deleted: u.deleted })) };
    },
  }),
  cmd({
    name: 'chat.channel.list', summary: '채널 목록(--all: 들어가지 않은 공개 채널 포함)', risk: 'R', human: 'member', untrusted: true,
    args: z.object({ all: A.bool('들어가지 않은 공개 채널도'), joined: A.bool('들어간 채널만(기본)'), no_dm: A.bool('DM 빼기'), include_archived: A.bool('보관된 채널도') }),
    async run(ctx, a) {
      if (a.all && a.joined) throw usage('--all과 --joined 중 하나만 주세요.');
      const { m } = await open(ctx);
      const r = await m.get('channelList', { query: { scope: a.all ? 'all' : 'joined', include_dm: !a.no_dm, include_archived: !!a.include_archived } });
      return { data: r.channels.map(slimChannel) };
    },
  }),
  cmd({
    name: 'chat.channel.get', summary: '채널 하나(내 안 읽은 수 포함)', risk: 'R', human: 'member', untrusted: true, positional: ['channel'],
    args: z.object({ channel: channelArg }),
    async run(ctx, a) {
      const { r } = await open(ctx);
      return { data: slimChannel(await r.channel(a.channel)) };
    },
  }),
  cmd({
    name: 'chat.channel.members', summary: '채널 구성원', risk: 'R', human: '채널 구성원', positional: ['channel'],
    args: z.object({ channel: channelArg }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const c = await r.channel(a.channel);
      const users = new Map((await r.allUsers()).map((u) => [u.id, u]));
      const res = await m.get('channelMembers', { params: { channel_id: c.id } });
      return { data: res.members.map((x) => ({ ...x, display_name: users.get(x.user_id)?.display_name ?? null, is_ai: users.get(x.user_id)?.is_ai ?? null })) };
    },
  }),
  cmd({
    name: 'chat.channel.join', summary: '공개 채널 참여', risk: 'W', cap: 'chat.write', human: 'member', positional: ['channel'],
    args: z.object({ channel: channelArg }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const c = await r.channel(a.channel);
      if (c.kind !== 'public') throw new PtError('FORBIDDEN', '공개 채널만 스스로 참여합니다. 비공개 채널은 구성원의 초대가 필요합니다.', { reason: 'forbidden' });
      const res = await m.write('channelJoin', { params: { channel_id: c.id }, target: c.id });
      return { data: { channel: slimChannel(res.channel), duplicate: res.duplicate } };
    },
  }),
  cmd({
    name: 'chat.channel.leave', summary: '채널 나가기', risk: 'W', cap: 'chat.manage', human: '채널 구성원', positional: ['channel'],
    args: z.object({ channel: channelArg }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const c = await r.channel(a.channel);
      return { data: await m.write('channelLeave', { params: { channel_id: c.id }, target: c.id }) };
    },
  }),
  cmd({
    name: 'chat.channel.create', summary: '채널 만들기(공개, --private면 비공개)', risk: 'W', cap: 'chat.manage', human: 'editor', positional: ['name'],
    args: z.object({ name: z.string().min(1).max(LIMITS.channelNameMax).describe('채널 이름(# 없이)'), private: A.bool('비공개 채널'), topic: z.string().max(LIMITS.channelTopicMax).optional(), invite: A.list('처음 함께 넣을 사람(이름·UUID, 쉼표)') }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const ids = [];
      for (const u of a.invite ?? []) ids.push((await r.user(u.replace(/^@/, ''))).id);
      const res = await m.write('channelCreate', { body: { kind: a.private ? 'private' : 'public', name: nfc(a.name.replace(/^#/, '')), topic: a.topic ?? '', member_ids: ids }, target: a.name });
      return { data: { channel: slimChannel(res.channel), duplicate: res.duplicate } };
    },
  }),
  cmd({
    name: 'chat.channel.invite', summary: '채널에 사람 초대', risk: 'W', cap: 'chat.manage', human: '채널 구성원', positional: ['channel'],
    args: z.object({ channel: channelArg, users: A.list('초대할 사람(이름·UUID, 쉼표)') }),
    async run(ctx, a) {
      if (!a.users?.length) throw usage('--users가 필요합니다.');
      const { m, r } = await open(ctx);
      const c = await r.channel(a.channel);
      const ids = [];
      for (const u of a.users) ids.push((await r.user(u.replace(/^@/, ''))).id);
      return { data: await m.write('channelInvite', { params: { channel_id: c.id }, body: { user_ids: ids }, target: c.id }) };
    },
  }),
  cmd({
    name: 'chat.channel.update', summary: '채널 이름·주제 바꾸기', risk: 'W', cap: 'chat.manage', human: '채널 소유자·admin', positional: ['channel'],
    args: z.object({ channel: channelArg, name: z.string().optional(), topic: z.string().max(LIMITS.channelTopicMax).optional() }),
    async run(ctx, a) {
      if (a.name === undefined && a.topic === undefined) throw usage('--name이나 --topic을 주세요.');
      const { m, r } = await open(ctx);
      const c = await r.channel(a.channel);
      const body: Record<string, string> = {};
      if (a.name !== undefined) body.name = nfc(a.name.replace(/^#/, ''));
      if (a.topic !== undefined) body.topic = a.topic;
      const res = await m.write('channelUpdate', { params: { channel_id: c.id }, body, target: c.id });
      return { data: { channel: slimChannel(res.channel), duplicate: res.duplicate } };
    },
  }),
  cmd({
    name: 'chat.channel.archive', summary: '채널 보관(새 메시지를 받지 않는다)', risk: 'D', cap: 'chat.manage', human: '채널 소유자·admin', positional: ['channel'],
    args: z.object({ channel: channelArg }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const c = await r.channel(a.channel);
      const res = await m.write('channelArchive', { params: { channel_id: c.id }, target: c.id, summary: `채널 보관: ${c.name ?? c.id}` });
      return { data: { channel: slimChannel(res.channel), duplicate: res.duplicate } };
    },
  }),
  cmd({
    name: 'chat.read', summary: '채널·DM의 메시지(최신부터, --before/--after/--around는 seq)', risk: 'R', human: '채널 구성원', untrusted: true, positional: ['target'],
    args: z.object({ target, limit: A.limit, before: A.optInt('이 seq 앞'), after: A.optInt('이 seq 뒤'), around: A.optInt('이 seq 주변'), include_dm: includeDmArg }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const c = await r.channel(a.target);
      dmGuard(m, c, a.include_dm, `pt chat read ${c.id}`);
      if ([a.before, a.after, a.around].filter((v) => v !== undefined).length > 1) throw usage('--before, --after, --around 중 하나만 주세요.');
      const res = await m.get('messageList', { params: { channel_id: c.id }, query: { before_seq: a.before, after_seq: a.after, around_seq: a.around, limit: a.limit } });
      return {
        data: { channel: { id: c.id, kind: c.kind, name: c.name }, messages: res.messages.map(slim), has_more_before: res.has_more_before, has_more_after: res.has_more_after },
      };
    },
  }),
  cmd({
    name: 'chat.get', summary: '메시지 하나(메시지 링크 MSG-42의 원문)', risk: 'R', human: '채널 구성원', untrusted: true, positional: ['message'],
    args: z.object({ message: msgArg, include_dm: includeDmArg }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const msg = (await m.get('messageGet', { params: { message_id: messageId(a.message) } })).message;
      const c = await r.channel(String(msg.channel_id));
      dmGuard(m, c, a.include_dm, `pt chat get ${a.message}`);
      return { data: { channel: { id: c.id, kind: c.kind, name: c.name }, message: slim(msg) } };
    },
  }),
  cmd({
    name: 'chat.thread.get', summary: '스레드(뿌리 메시지와 답글)', risk: 'R', human: '채널 구성원', untrusted: true, positional: ['message'],
    args: z.object({ message: msgArg, after: A.optInt('이 답글 ID 뒤'), limit: A.limit, include_dm: includeDmArg }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const res = await m.get('replies', { params: { message_id: messageId(a.message) }, query: { after_id: a.after, limit: a.limit } });
      const c = await r.channel(String(res.root.channel_id));
      dmGuard(m, c, a.include_dm, `pt chat thread get ${a.message}`);
      return { data: { root: slim(res.root), replies: res.replies.map(slim), has_more: res.has_more } };
    },
  }),
  ...([['subscribe', '스레드 답글 알림 받기(답글을 쓰지 않아도)', 'threadSubscribe'], ['unsubscribe', '스레드 답글 알림 끄기(멘션은 계속 알린다)', 'threadUnsubscribe']] as const).map(([verb, summary, route]) => cmd({
    name: `chat.thread.${verb}`, summary, risk: 'W', cap: 'chat.write', human: '채널 구성원', positional: ['message'],
    args: z.object({ message: msgArg }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      const msg = (await m.get('messageGet', { params: { message_id: messageId(a.message) } })).message;
      const rootId = msg.thread_root_id ?? msg.id;   // 답글을 가리켜도 그 스레드를 다룬다
      return { data: await m.write(route, { params: { message_id: rootId }, target: rootId }) };
    },
  })),
  cmd({
    name: 'chat.send', summary: '메시지 보내기(@사용자는 DM, --thread는 스레드 답글, --attach는 파일)', risk: 'W', cap: 'chat.write', human: '채널 구성원', untrusted: true, positional: ['target'],
    args: z.object({
      target, ...bodyArgs,
      thread: A.optRef('스레드 뿌리 메시지(MSG-42)'),
      attach: A.list('붙일 파일 경로(여러 번 또는 쉼표)'),
      file_id: A.list('이미 올린 파일 ID'),
      mention: A.list('앞에 멘션할 사람(이름·UUID)'),
      title: z.string().optional().describe('포스트형 채널의 새 글 제목(그 채널에서는 필수, 100자까지)'),
    }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      return sendMessage(m, r, a.target, a);
    },
  }),
  cmd({
    name: 'chat.reply', summary: '스레드에 답하기(뿌리 메시지의 채널로)', risk: 'W', cap: 'chat.write', human: '채널 구성원', untrusted: true, positional: ['message'],
    args: z.object({ message: msgArg, ...bodyArgs, attach: A.list('붙일 파일 경로'), mention: A.list('앞에 멘션할 사람') }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const root = (await m.get('messageGet', { params: { message_id: messageId(a.message) } })).message;
      const rootId = root.thread_root_id ?? root.id;   // 답글을 가리켜도 같은 스레드에 단다
      return sendMessage(m, r, String(root.channel_id), { ...a, thread: String(rootId) });
    },
  }),
  cmd({
    name: 'chat.edit', summary: '내 메시지 고치기', risk: 'W', cap: 'chat.write', human: '작성자', untrusted: true, positional: ['message'],
    args: z.object({ message: msgArg, ...bodyArgs }),
    async run(ctx, a) {
      const body = readBody(a);
      if (!body?.trim()) throw usage('--body나 --body-file이 필요합니다.');
      const { m } = await open(ctx);
      checkBody(body, m.isAi);
      const id = messageId(a.message);
      const res = await m.write('messageEdit', { params: { message_id: id }, body: { body }, target: id });
      return { data: { message: slim(res.message), duplicate: res.duplicate } };
    },
  }),
  cmd({
    name: 'chat.delete', summary: '내 메시지 지우기(본문은 바로 지워진다)', risk: 'W', cap: 'chat.write', human: '작성자', positional: ['message'],
    args: z.object({ message: msgArg }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      const id = messageId(a.message);
      return { data: await m.write('messageDelete', { params: { message_id: id }, target: id }) };
    },
  }),
  cmd({
    name: 'chat.react.add', summary: '반응 달기', risk: 'W', cap: 'chat.write', human: '채널 구성원', positional: ['message', 'emoji'],
    args: z.object({ message: msgArg, emoji: z.string().min(1).max(LIMITS.emojiMax).describe('이모지(예: 👍 또는 :thumbsup:)') }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      const id = messageId(a.message);
      return { data: await m.write('reactionAdd', { params: { message_id: id }, body: { emoji: a.emoji }, target: id }) };
    },
  }),
  cmd({
    name: 'chat.react.rm', summary: '반응 지우기', risk: 'W', cap: 'chat.write', human: '채널 구성원', positional: ['message', 'emoji'],
    args: z.object({ message: msgArg, emoji: z.string().min(1).max(LIMITS.emojiMax) }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      const id = messageId(a.message);
      return { data: await m.write('reactionRemove', { params: { message_id: id, emoji: a.emoji }, target: id }) };
    },
  }),
  cmd({
    name: 'chat.pin.list', summary: '채널에 고정한 메시지(최근에 고정한 것부터)', risk: 'R', human: '채널 구성원', untrusted: true, positional: ['channel'],
    args: z.object({ channel: target, include_dm: includeDmArg }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      await m.requireFeature(SERVER_FEATURES.pins, '메시지 고정');
      const c = await r.channel(a.channel);
      dmGuard(m, c, a.include_dm, `pt chat pin list ${c.id}`);
      const res = await m.get('pinList', { params: { channel_id: c.id } });
      return { data: { channel: { id: c.id, kind: c.kind, name: c.name }, max: res.max, pins: res.pins.map((p) => ({ ...slim(p.message), pinned_by: p.pinned_by, pinned_at: p.pinned_at })) } };
    },
  }),
  cmd({
    name: 'chat.pin.add', summary: '메시지를 채널에 고정(채널마다 50개까지)', risk: 'W', cap: 'chat.write', human: '채널 구성원', positional: ['message'],
    args: z.object({ message: msgArg }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      await m.requireFeature(SERVER_FEATURES.pins, '메시지 고정');
      const id = messageId(a.message);
      return { data: await m.write('pinAdd', { params: { message_id: id }, target: id }) };
    },
  }),
  cmd({
    name: 'chat.pin.rm', summary: '고정 풀기(고정한 사람·글쓴이·채널 소유자·관리자)', risk: 'W', cap: 'chat.write', human: '고정한 사람·글쓴이·채널 소유자·admin', positional: ['message'],
    args: z.object({ message: msgArg }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      await m.requireFeature(SERVER_FEATURES.pins, '메시지 고정');
      const id = messageId(a.message);
      return { data: await m.write('pinRemove', { params: { message_id: id }, target: id }) };
    },
  }),
  cmd({
    name: 'chat.saved.list', summary: '내 저장함(나만 보인다), 최근에 저장한 것부터', risk: 'R', human: 'member', untrusted: true,
    args: z.object({ include_dm: includeDmArg, limit: A.limit, cursor: A.cursor }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      await m.requireFeature(SERVER_FEATURES.saved, '저장함');
      const res = await m.get('savedList', { query: { include_dm: includeDm(m, a.include_dm), cursor: a.cursor, limit: a.limit } });
      return {
        data: res.items.map((i) => ({ channel_name: i.channel_name, channel_kind: i.channel_kind, saved_at: i.saved_at, ...slim(i.message) })),
        page: { next_cursor: res.next_cursor, limit: a.limit },
      };
    },
  }),
  cmd({
    name: 'chat.saved.add', summary: '메시지를 내 저장함에 담기', risk: 'W', cap: 'chat.write', human: '채널 구성원', positional: ['message'],
    args: z.object({ message: msgArg }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      await m.requireFeature(SERVER_FEATURES.saved, '저장함');
      const id = messageId(a.message);
      return { data: await m.write('savedAdd', { params: { message_id: id }, target: id }) };
    },
  }),
  cmd({
    name: 'chat.saved.rm', summary: '내 저장함에서 빼기', risk: 'W', cap: 'chat.write', human: 'member', positional: ['message'],
    args: z.object({ message: msgArg }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      await m.requireFeature(SERVER_FEATURES.saved, '저장함');
      const id = messageId(a.message);
      return { data: await m.write('savedRemove', { params: { message_id: id }, target: id }) };
    },
  }),
  cmd({
    name: 'chat.search', summary: '메시지 검색(두 글자 이상 권장, 낱말끼리 AND)', risk: 'R', human: 'member', untrusted: true, positional: ['query'],
    args: z.object({ query: z.string().trim().min(1).max(LIMITS.searchQueryMax), in: A.optRef('채널 하나로 좁히기'), include_dm: includeDmArg, limit: A.limit, cursor: A.cursor }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const c = a.in ? await r.channel(a.in) : undefined;
      if (c) dmGuard(m, c, a.include_dm, `pt chat search "${a.query}" --in ${c.id}`);
      const res = await m.get('search', { query: { q: a.query, channel_id: c?.id, include_dm: c ? isDm(c) || includeDm(m, a.include_dm) : includeDm(m, a.include_dm), cursor: a.cursor, limit: a.limit } });
      return {
        data: res.hits.map((h) => ({ channel_name: h.channel_name, channel_kind: h.channel_kind, ...slim(h.message) })),
        page: { next_cursor: res.next_cursor, limit: a.limit },
      };
    },
  }),
  cmd({
    name: 'chat.refs', summary: '언급된 대화: 공유 코드를 인용한 메시지(내가 참여한 채널만), 최신순', risk: 'R', human: 'member', untrusted: true, positional: ['code'],
    args: z.object({ code: A.ref('공유 코드: DOC-12, DOC-12@v3(그 버전만), ITEM-45, ISSUE-5, BUILD-0.0.3'), include_dm: includeDmArg, limit: A.limit, cursor: A.cursor }),
    async run(ctx, a) {
      const q = refQuery(a.code);
      const { m } = await open(ctx);
      let res;
      try {
        res = await m.get('refMessages', { query: { ...q.query, include_dm: includeDm(m, a.include_dm), cursor: a.cursor, limit: a.limit } });
      } catch (e) {
        // 이 경로에는 대상별 404가 없다. 404는 경로를 모르는 옛 메신저 서버다
        if (e instanceof PtError && e.status === 404) throw new PtError('UNSUPPORTED', '메신저 서버가 언급된 대화를 지원하지 않습니다. 서버 업데이트가 필요합니다.', { reason: 'server_outdated' });
        throw e;
      }
      return {
        data: { code: q.code, total: res.total, messages: res.hits.map((h) => ({ channel_name: h.channel_name, channel_kind: h.channel_kind, versions: h.versions, ...slim(h.message) })) },
        page: { next_cursor: res.next_cursor, limit: a.limit },
      };
    },
  }),
  cmd({
    name: 'chat.unread', summary: '채널별 안 읽은 수·멘션 수(서버 기준)', risk: 'R', human: 'member',
    args: z.object({ include_dm: A.bool('DM도(기본 넣음, --no-include-dm으로 뺀다)') }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const res = await m.get('unread', { query: { include_dm: a.include_dm ?? true } });
      const names = new Map((await r.allChannels()).map((c) => [c.id, c]));
      const rows = res.channels.filter((x) => x.unread_count > 0 || x.mention_count > 0)
        .map((x) => ({ ...x, name: names.get(x.channel_id)?.name ?? null, kind: names.get(x.channel_id)?.kind ?? null }));
      return { data: { channels: rows, total_unread: rows.reduce((s, x) => s + x.unread_count, 0), total_mentions: rows.reduce((s, x) => s + x.mention_count, 0) } };
    },
  }),
  cmd({
    name: 'chat.inbox', summary: '나를 부른 메시지(멘션·DM·구독 스레드), 최신순', risk: 'R', human: 'member', untrusted: true,
    args: z.object({ limit: A.limit, cursor: A.cursor, include_dm: includeDmArg, include_ai: A.bool('AI가 쓴 글도(기본 뺀다)') }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      const res = await m.get('inbox', { query: { cursor: a.cursor, limit: a.limit, include_dm: includeDm(m, a.include_dm), include_ai: !!a.include_ai } });
      return { data: res.items.map((i) => ({ ...i, ref: `MSG-${i.message_id}` })), page: { next_cursor: res.next_cursor, limit: a.limit } };
    },
  }),
  cmd({
    name: 'chat.mark-read', summary: '읽음 처리(--upto seq까지, 없으면 끝까지)', risk: 'W', cap: 'chat.write', human: '채널 구성원', positional: ['channel'],
    args: z.object({ channel: target, upto: A.optInt('이 seq까지') }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const c = await r.channel(a.channel);
      return { data: await m.write('markRead', { params: { channel_id: c.id }, body: a.upto === undefined ? {} : { upto_seq: a.upto }, target: c.id }) };
    },
  }),
  cmd({
    name: 'chat.presence.list', summary: '사람들의 상태(online·away·dnd·offline)와 한 줄 글. 사용자를 주면 그 사람만', risk: 'R', human: 'member', untrusted: true, positional: ['user'],
    args: z.object({ user: A.optRef('사용자(@이름·@me·UUID)'), all: A.bool('접속하지 않은 사람도(기본은 접속했거나 상태가 있는 사람만)') }),
    async run(ctx, a) {
      const { m, r } = await open(ctx);
      const res = await statusCall(m.get('statusList'));
      const online = new Set(res.online_user_ids);
      const by = new Map(res.statuses.map((s) => [s.user_id, s]));
      const users = a.user ? [await r.user(a.user.replace(/^@/, ''))]
        : (await r.allUsers()).filter((u) => !u.deleted && u.status === 'active' && (a.all || online.has(u.id) || by.has(u.id)));
      return { data: users.map((u) => ({ ...brief(u), ...slimStatus(by.get(u.id) ?? noStatus(u.id), online.has(u.id)) })) };
    },
  }),
  cmd({
    name: 'chat.presence.set', summary: '내 상태 바꾸기: 자리 비움·방해 금지·한 줄 글과 지울 때. 주지 않은 값은 그대로', risk: 'W', cap: 'chat.write', human: 'member',
    args: z.object({
      mode: z.enum(['auto', 'away', 'dnd']).optional().describe('auto(접속 상태대로), away(자리 비움), dnd(방해 금지: 알림 창·소리·벨을 막는다)'),
      text: z.string().max(LIMITS.statusTextMax).optional().describe(`한 줄 상태(${LIMITS.statusTextMax}자까지, 빈 글이면 지운다)`),
      for: z.string().optional().describe('이만큼 뒤에 지운다: 30m, 2h, 1d, today(오늘까지), none(지우지 않음)'),
      until: z.string().optional().describe('이 시각에 지운다(ISO 8601)'),
    }),
    async run(ctx, a) {
      const expires = statusExpiry(a);
      if (a.mode === undefined && a.text === undefined && expires === undefined) throw usage('--mode, --text, --for·--until 가운데 하나는 주세요. 지우려면 pt chat presence clear');
      const { m } = await open(ctx);
      const cur = (await statusCall(m.get('statusList'))).statuses.find((s) => s.user_id === m.me.id) ?? noStatus(m.me.id);
      const body = { mode: a.mode ?? cur.mode, text: a.text ?? cur.text, expires_at: expires === undefined ? cur.expires_at : expires };
      const res = await statusCall(m.write('statusSet', { body, target: m.me.id }));
      return { data: { mode: res.status.mode, text: res.status.text, expires_at: res.status.expires_at, duplicate: res.duplicate } };
    },
  }),
  cmd({
    name: 'chat.presence.clear', summary: '내 상태 지우기(온라인으로)', risk: 'W', cap: 'chat.write', human: 'member',
    args: z.object({}),
    async run(ctx) {
      const { m } = await open(ctx);
      const res = await statusCall(m.write('statusSet', { body: { mode: 'auto', text: '', expires_at: null }, target: m.me.id }));
      return { data: { mode: res.status.mode, text: res.status.text, expires_at: res.status.expires_at, duplicate: res.duplicate } };
    },
  }),
  cmd({
    name: 'chat.file.upload', summary: '파일 올리기(25MB까지, 실행 파일 거부). 보낼 때 --file-id로 붙인다', risk: 'W', cap: 'chat.write', human: 'member', positional: ['path'],
    args: z.object({ path: A.file('올릴 파일'), name: z.string().max(LIMITS.fileNameMax).optional().describe('저장할 이름'), type: z.string().max(128).optional().describe('MIME 형식') }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      const res = await uploadOne(m, a.path, a.name, a.type);
      return { data: { file: res.file, duplicate: res.duplicate } };
    },
  }),
  cmd({
    name: 'chat.file.get', summary: '파일 내려받기(메시지를 볼 수 있는 사람만)', risk: 'R', human: '채널 구성원', positional: ['file'],
    args: z.object({ file: z.string().regex(UUID_RE, '파일 ID(UUID)').describe('파일 ID'), out: z.string().optional().describe('저장 경로(폴더면 원래 이름으로)'), meta_only: A.bool('내용 없이 정보만'), force: A.bool('있는 파일 덮어쓰기') }),
    async run(ctx, a) {
      const { m } = await open(ctx);
      const meta = (await m.get('fileMeta', { params: { file_id: a.file.toLowerCase() } })).file;
      if (a.meta_only) return { data: meta };
      if (meta.status !== 'ready') throw new PtError('FORBIDDEN', '차단된 파일입니다.', { reason: 'file_blocked' });
      const safe = meta.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '_') || meta.id;
      let to = resolvePath(a.out ?? safe);
      if (existsSync(to) && statSync(to).isDirectory()) to = join(to, safe);
      if (existsSync(to) && !a.force) throw new PtError('CONFLICT', `이미 있는 파일입니다: ${to} (--force로 덮어쓰기)`, { reason: 'file_exists' });
      const bytes = await m.download(meta.id, to, LIMITS.fileBytesMax + 1024);
      return { data: { file: meta, path: to, bytes } };
    },
  }),
  cmd({
    name: 'chat.admin.stats', summary: '메신저 서버 운영 상태(사람 관리자, 재확인 30분 안)', risk: 'R', cap: 'chat.admin', human: 'admin',
    args: z.object({}),
    async run(ctx) {
      const { m } = await open(ctx);
      return { data: await m.get('adminStats') };
    },
  }),
];

interface SendArgs { body?: string; body_file?: string; thread?: string; attach?: string[]; file_id?: string[]; mention?: string[]; title?: string }

async function sendMessage(m: MessengerClient, r: Resolver, targetRef: string, a: SendArgs) {
  let body = readBody(a) ?? '';
  const t = parseTarget(targetRef);
  // 멘션: 저장 형식 @[이름](uuid) [기존 댓글 방식]
  const mentions: string[] = [];
  for (const u of a.mention ?? []) {
    const user = await r.user(u.replace(/^@/, ''));
    mentions.push(`@[${user.display_name.replace(/[[\]()]/g, '')}](${user.id})`);
  }
  if (mentions.length) body = `${mentions.join(' ')} ${body}`;
  checkBody(body, m.isAi);
  if (!body.trim() && !a.attach?.length && !a.file_id?.length) throw usage('--body, --body-file, --attach 중 하나가 필요합니다.');
  if (m.isAi) aiSendCheck(m.me.id);
  const fileCount = (a.attach?.length ?? 0) + (a.file_id?.length ?? 0);
  if (fileCount > LIMITS.filesPerMessageMax) throw usage(`파일은 한 메시지에 ${LIMITS.filesPerMessageMax}개까지입니다.`);
  for (const f of a.file_id ?? []) if (!UUID_RE.test(f)) throw usage(`파일 ID 형식이 올바르지 않습니다: ${f}`);
  const threadRoot = a.thread !== undefined ? messageId(a.thread) : null;
  const title = a.title?.normalize('NFC').trim() || null;
  if (title && threadRoot !== null) throw usage('--title은 새 글에만 씁니다(답글·댓글에는 쓰지 않습니다).');
  if (title && [...title].length > LIMITS.postTitleMax) throw usage(`제목은 ${LIMITS.postTitleMax}자까지입니다.`);

  // 대상 채널(DM이면 찾거나 연다)
  let channelId: number;
  let opened = false;
  if (t.kind === 'user') {
    const u = await r.user(t.ref);
    const dm = await r.dmWith(u.id);
    if (dm) channelId = dm.id;
    else if (m.isAi) {
      // AI는 새 DM을 열지 않는다(설계 10.2·10.3). 서버도 PT403 ai_cannot_open_dm으로 거절한다.
      throw new PtError('FORBIDDEN', `AI 계정은 새 DM을 열 수 없습니다. ${u.display_name}이(가) 먼저 DM을 보내야 합니다.`, { reason: 'ai_cannot_open_dm' });
    } else {
      const res = await m.write('dmOpen', { body: { user_ids: [u.id] }, target: u.id });
      channelId = res.channel.id;
      opened = !res.duplicate;
    }
  } else {
    channelId = (await r.channel(targetRef)).id;
  }

  const fileIds = [...(a.file_id ?? []).map((x) => x.toLowerCase())];
  const uploaded = [];
  for (const p of a.attach ?? []) {
    const up = await uploadOne(m, p);
    fileIds.push(up.file.id);
    uploaded.push({ id: up.file.id, name: up.file.name, size: up.file.size });
  }
  const res = await m.write('messageSend', { params: { channel_id: channelId }, body: { body, thread_root_id: threadRoot, file_ids: fileIds, ...(title ? { title } : {}) }, target: channelId });
  if (m.isAi && !res.duplicate) aiSendRecord(m.me.id);
  return { data: { message: slim(res.message), duplicate: res.duplicate, ...(opened ? { dm_opened: true } : {}), ...(uploaded.length ? { uploaded } : {}) } };
}
