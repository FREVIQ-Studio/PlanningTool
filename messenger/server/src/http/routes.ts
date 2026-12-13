// 경로 처리기 (protocol ROUTES 하나에 처리기 하나).
// 모든 경로는 정책(policy)을 선언한다. 정책이 없는 경로가 있으면 서버가 시작하지 않는다(설계 11.2-2).
// 정책은 이 경로가 어떤 판정을 거치는지 적은 것이고, 실제 판정은 authz.ts와 *For 접근 함수가 한다.
import { readFileSync, statSync } from 'node:fs';
import { LIMITS, PROTOCOL_VERSION, ROUTES, SERVER_FEATURES, type RouteName } from '@folio/messenger-protocol';
import type { Actor, AppContext } from '../context';
import { fileFor } from '../authz';
import { revokeSession, epoch } from '../auth/sessions';
import * as ch from '../services/channels';
import * as msg from '../services/messages';
import * as pins from '../services/pins';
import { search } from '../services/search';
import { refMessages } from '../services/refs';
import { joinVoice } from '../services/voice';
import { actorSeesVoiceChat, channelForClient } from '../services/voiceChat';
import { answerCall, declineCall, endCall, startCall } from '../services/calls';
import { listStatuses, setStatus, statusOf, type StatusInput } from '../services/status';
import { diskFree, filesBytes, usageLevel } from '../services/files';
import { fileView, prefsOf, userView, type UserRow } from '../services/views';
import { E } from '../util/errors';
import { iso } from '../util/misc';

export const POLICIES = [
  'public', // 인증 없음(인증 전 경로 셋)
  'self', // 세션 본인 자료만
  'channel.visible', // 공개 채널 또는 구성원(비공개·DM은 404)
  'channel.member', // 채널 구성원
  'channel.create', // editor 이상(+ AI chat.manage)
  'channel.manage', // 소유자 또는 관리자(재확인 30분)
  'dm', // DM 열기(AI는 기존 DM만)
  'message.member', // 메시지 채널의 구성원
  'message.author', // 메시지 작성자
  'file.reader', // 올린 사람(붙기 전) 또는 붙은 메시지 채널 구성원
  'file.upload', // chat.write + 한도
  'admin', // 사람 admin + 재확인 30분
] as const;
export type Policy = (typeof POLICIES)[number];

export interface Call {
  ctx: AppContext;
  actor: Actor;
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  body: Record<string, unknown>;
  requestId: string | null;
}

export interface ReadHandler {
  policy: Policy;
  kind: 'read';
  run(c: Call): unknown;
}
/** 쓰기: 처음 실행(write)과 같은 요청 ID 재전송 때 지금 상태로 다시 읽기(replay) */
export interface WriteHandler {
  policy: Policy;
  kind: 'write';
  write(c: Call): { result: Record<string, unknown>; ref: string };
  replay(c: Call, ref: string): Record<string, unknown>;
}
export interface SpecialHandler {
  policy: Policy;
  kind: 'special';
}
export type Handler = ReadHandler | WriteHandler | SpecialHandler;

const P = <T>(c: Call, k: string) => c.params[k] as T;
const B = <T>(c: Call) => c.body as T;
const Q = <T>(c: Call) => c.query as T;

const channelRes = (c: Call, id: number) => ({ channel: channelForClient(c.actor, ch.channelViewById(c.ctx, c.actor, id)) });

export function lastBackupAt(ctx: AppContext): string | null {
  try {
    const j = JSON.parse(readFileSync(ctx.config.paths.lastBackup, 'utf8').replace(/^﻿/, '')) as { at?: string; finished_at?: string; ok?: boolean; last_success_at?: string | null };
    // 마지막 '성공' 시각. 실패한 시도는 백업 시각을 새로 하지 않는다(3일 경고 띠가 그대로 떠야 한다)
    const at = j.last_success_at !== undefined ? j.last_success_at : j.ok === false ? null : (j.finished_at ?? j.at);
    return at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : null;
  } catch {
    return null;
  }
}

export function dbBytes(ctx: AppContext): number {
  let n = 0;
  for (const suf of ['', '-wal', '-shm']) {
    try {
      n += statSync(ctx.config.paths.db + suf).size;
    } catch {
      /* 없음 */
    }
  }
  return n;
}

export const HANDLERS: { [K in RouteName]: Handler } = {
  health: { policy: 'public', kind: 'read', run: (c) => ({ ok: true, version: c.ctx.version }) },
  meta: {
    policy: 'public',
    kind: 'read',
    run: (c) => ({
      server_version: c.ctx.version,
      protocol_version: PROTOCOL_VERSION,
      min_client_version: c.ctx.config.min_client_version,
      epoch: epoch(c.ctx),
      aud: c.ctx.config.aud,
      limits: { message_body_max: LIMITS.messageBodyMax, file_bytes_max: LIMITS.fileBytesMax, image_side_max: LIMITS.imageSideMax },
      features: Object.values(SERVER_FEATURES),
    }),
  },
  // 인증 경로는 http/server.ts가 직접 처리한다(세션 없이 들어오거나 기한 밖에서도 통과)
  authTicket: { policy: 'public', kind: 'special' },
  authReverify: { policy: 'self', kind: 'special' },
  authLogout: { policy: 'self', kind: 'special' },
  sessionList: {
    policy: 'self',
    kind: 'read',
    run: (c) => ({
      sessions: c.ctx.db
        .all<{ id: string; kind: 'app' | 'cli' | 'mcp'; agent: string | null; client_version: string | null; created_at: number; last_used_at: number; reverified_at: number }>(
          'select * from sessions where user_id = ? and revoked_at is null order by created_at', c.actor.id)
        .map((s) => ({
          id: s.id, kind: s.kind, agent: s.agent, client_version: s.client_version, created_at: iso(s.created_at),
          last_used_at: iso(s.last_used_at), reverified_at: iso(s.reverified_at), current: s.id === c.actor.session.id,
        })),
    }),
  },
  sessionRevoke: {
    policy: 'self',
    kind: 'read',
    run: (c) => {
      const id = P<string>(c, 'session_id');
      c.ctx.db.tx(() => {
        const s = c.ctx.db.get('select 1 from sessions where id = ? and user_id = ? and revoked_at is null', id, c.actor.id);
        if (!s) throw E.notFound('세션을 찾을 수 없습니다.');
        revokeSession(c.ctx, id, 'revoked_by_user');
      });
      return { ok: true };
    },
  },

  sync: {
    policy: 'self',
    kind: 'read',
    run: (c) =>
      c.ctx.db.read(() => {
        const { db } = c.ctx;
        const syncEventId = db.get<{ m: number | null }>('select max(id) as m from events')!.m ?? 0;
        const users = db.all<UserRow>('select * from users order by display_name, id').map(userView);
        const me = users.find((u) => u.id === c.actor.id)!;
        return {
          epoch: epoch(c.ctx),
          sync_event_id: syncEventId,
          me,
          users,
          channels: ch.listChannels(c.ctx, c.actor, { scope: 'joined', include_dm: true, include_archived: true }).map((x) => channelForClient(c.actor, x)),
          prefs: prefsOf(db, c.actor.id),
          server_time: iso(c.ctx.clock.now()),
          online_user_ids: c.ctx.sink.onlineUserIds(),
          invites: ch.listInvites(c.ctx, c.actor),
          channel_order: ch.channelOrder(c.ctx, c.actor.id),
          saved_message_ids: pins.savedIds(c.ctx, c.actor.id),
          user_statuses: listStatuses(c.ctx),
        };
      }),
  },
  userList: { policy: 'self', kind: 'read', run: (c) => ({ users: c.ctx.db.all<UserRow>('select * from users order by display_name, id').map(userView) }) },

  channelList: { policy: 'channel.visible', kind: 'read', run: (c) => ({ channels: ch.listChannels(c.ctx, c.actor, Q(c)).map((x) => channelForClient(c.actor, x)) }) },
  channelCreate: {
    policy: 'channel.create',
    kind: 'write',
    write: (c) => {
      const { id } = ch.createChannel(c.ctx, c.actor, B(c));
      return { result: channelRes(c, id), ref: String(id) };
    },
    replay: (c, ref) => channelRes(c, Number(ref)),
  },
  dmOpen: {
    policy: 'dm',
    kind: 'write',
    write: (c) => {
      const { id } = ch.openDm(c.ctx, c.actor, B<{ user_ids: string[] }>(c).user_ids);
      return { result: channelRes(c, id), ref: String(id) };
    },
    replay: (c, ref) => channelRes(c, Number(ref)),
  },
  channelGet: { policy: 'channel.visible', kind: 'read', run: (c) => ({ channel: ch.getChannel(c.ctx, c.actor, P(c, 'channel_id')), duplicate: false }) },
  channelUpdate: {
    policy: 'channel.manage',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'channel_id');
      ch.updateChannel(c.ctx, c.actor, id, B(c));
      return { result: channelRes(c, id), ref: String(id) };
    },
    replay: (c, ref) => channelRes(c, Number(ref)),
  },
  channelArchive: {
    policy: 'channel.manage',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'channel_id');
      ch.archiveChannel(c.ctx, c.actor, id);
      return { result: channelRes(c, id), ref: String(id) };
    },
    replay: (c, ref) => channelRes(c, Number(ref)),
  },
  channelJoin: {
    policy: 'channel.visible',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'channel_id');
      ch.joinPublic(c.ctx, c.actor, id);
      return { result: channelRes(c, id), ref: String(id) };
    },
    replay: (c, ref) => channelRes(c, Number(ref)),
  },
  channelLeave: {
    policy: 'channel.member',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'channel_id');
      ch.leaveChannel(c.ctx, c.actor, id);
      return { result: { channel_id: id }, ref: String(id) };
    },
    replay: (_c, ref) => ({ channel_id: Number(ref) }),
  },
  channelMembers: { policy: 'channel.visible', kind: 'read', run: (c) => ({ members: ch.members(c.ctx, c.actor, P(c, 'channel_id')) }) },
  channelInvite: {
    policy: 'channel.member',
    kind: 'write',
    write: (c) => {
      const added = ch.invite(c.ctx, c.actor, P(c, 'channel_id'), B<{ user_ids: string[] }>(c).user_ids);
      return { result: { added }, ref: JSON.stringify(added) };
    },
    replay: (_c, ref) => ({ added: JSON.parse(ref) as string[] }),
  },
  channelKick: {
    policy: 'channel.manage',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'channel_id');
      const uid = P<string>(c, 'user_id').toLowerCase();
      ch.kick(c.ctx, c.actor, id, uid);
      return { result: { channel_id: id, user_id: uid }, ref: `${id}:${uid}` };
    },
    replay: (_c, ref) => {
      const [id, uid] = ref.split(':');
      return { channel_id: Number(id), user_id: uid };
    },
  },
  channelMyPrefs: {
    policy: 'channel.member',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'channel_id');
      return { result: { me: ch.setMyPrefs(c.ctx, c.actor, id, B(c)) }, ref: String(id) };
    },
    replay: (c, ref) => ({ me: ch.channelViewById(c.ctx, c.actor, Number(ref)).me }),
  },
  channelDecline: {
    policy: 'channel.visible',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'channel_id');
      ch.declineInvite(c.ctx, c.actor, id);
      return { result: { channel_id: id }, ref: String(id) };
    },
    replay: (_c, ref) => ({ channel_id: Number(ref) }),
  },
  channelOrder: {
    policy: 'self',
    kind: 'write',
    write: (c) => {
      const ids = ch.setChannelOrder(c.ctx, c.actor, B<{ channel_ids: number[] }>(c).channel_ids);
      return { result: { channel_ids: ids }, ref: JSON.stringify(ids) };
    },
    replay: (_c, ref) => ({ channel_ids: JSON.parse(ref) as number[] }),
  },
  voiceJoin: { policy: 'channel.member', kind: 'read', run: (c) => joinVoice(c.ctx, c.actor, P(c, 'channel_id')) },
  // DM 통화(0.7.1): 신호만, 상태는 메모리. 판정은 services/calls.ts(DM 구성원, 사람만)
  callStart: { policy: 'channel.member', kind: 'read', run: (c) => startCall(c.ctx, c.actor, P(c, 'channel_id'), B<{ force: boolean }>(c).force) },
  callAnswer: { policy: 'channel.member', kind: 'read', run: (c) => answerCall(c.ctx, c.actor, P(c, 'channel_id')) },
  callDecline: { policy: 'channel.member', kind: 'read', run: (c) => declineCall(c.ctx, c.actor, P(c, 'channel_id')) },
  callEnd: { policy: 'channel.member', kind: 'read', run: (c) => endCall(c.ctx, c.actor, P(c, 'channel_id')) },
  markRead: {
    policy: 'channel.member',
    kind: 'write',
    write: (c) => {
      const r = ch.markRead(c.ctx, c.actor, P(c, 'channel_id'), B<{ upto_seq?: number }>(c).upto_seq);
      return { result: r, ref: String(r.channel_id) };
    },
    replay: (c, ref) => {
      const v = ch.channelViewById(c.ctx, c.actor, Number(ref));
      const me = v.me ?? { last_read_seq: 0, unread_count: 0, mention_count: 0 };
      return { channel_id: v.id, last_read_seq: me.last_read_seq, unread_count: me.unread_count, mention_count: me.mention_count };
    },
  },

  messageList: { policy: 'channel.member', kind: 'read', run: (c) => msg.listMessages(c.ctx, c.actor, P(c, 'channel_id'), Q(c)) },
  messageSend: {
    policy: 'channel.member',
    kind: 'write',
    write: (c) => {
      const id = msg.sendMessage(c.ctx, c.actor, P(c, 'channel_id'), B(c), c.requestId!);
      return { result: { message: msg.messageById(c.ctx, id) }, ref: String(id) };
    },
    replay: (c, ref) => ({ message: msg.messageById(c.ctx, Number(ref)) }),
  },
  messageGet: { policy: 'message.member', kind: 'read', run: (c) => ({ message: msg.getMessage(c.ctx, c.actor, P(c, 'message_id')) }) },
  messageEdit: {
    policy: 'message.author',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'message_id');
      const b = B<{ body: string; title?: string }>(c);
      msg.editMessage(c.ctx, c.actor, id, b.body, b.title);
      return { result: { message: msg.messageById(c.ctx, id) }, ref: String(id) };
    },
    replay: (c, ref) => ({ message: msg.messageById(c.ctx, Number(ref)) }),
  },
  messageDelete: {
    policy: 'message.author',
    kind: 'write',
    write: (c) => {
      const row = msg.deleteMessage(c.ctx, c.actor, P(c, 'message_id'));
      return {
        result: { id: row.id, channel_id: row.channel_id, seq: row.seq, thread_root_id: row.thread_root_id, deleted_at: iso(row.deleted_at!) },
        ref: String(row.id),
      };
    },
    replay: (c, ref) => {
      const m = msg.messageById(c.ctx, Number(ref));
      return { id: m.id, channel_id: m.channel_id, seq: m.seq, thread_root_id: m.thread_root_id, deleted_at: m.deleted_at ?? iso(c.ctx.clock.now()) };
    },
  },
  replies: { policy: 'message.member', kind: 'read', run: (c) => msg.replies(c.ctx, c.actor, P(c, 'message_id'), Q(c)) },
  pinList: { policy: 'channel.member', kind: 'read', run: (c) => pins.listPins(c.ctx, c.actor, P(c, 'channel_id')) },
  // 푸는 권한은 authz 'message.unpin'이 본다(고정한 사람·글쓴이·소유자·관리자)
  pinAdd: {
    policy: 'message.member',
    kind: 'write',
    write: (c) => {
      const r = pins.addPin(c.ctx, c.actor, P(c, 'message_id'));
      return { result: r, ref: `${r.message_id}:${r.channel_id}` };
    },
    replay: (c, ref) => {
      const [id, chId] = ref.split(':').map(Number);
      return pins.pinState(c.ctx, id!, chId!);
    },
  },
  pinRemove: {
    policy: 'message.member',
    kind: 'write',
    write: (c) => {
      const r = pins.removePin(c.ctx, c.actor, P(c, 'message_id'));
      return { result: r, ref: `${r.message_id}:${r.channel_id}` };
    },
    replay: (c, ref) => {
      const [id, chId] = ref.split(':').map(Number);
      return pins.pinState(c.ctx, id!, chId!);
    },
  },
  savedList: { policy: 'self', kind: 'read', run: (c) => pins.listSaved(c.ctx, c.actor, Q(c)) },
  savedAdd: {
    policy: 'message.member',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'message_id');
      return { result: pins.addSaved(c.ctx, c.actor, id), ref: String(id) };
    },
    replay: (c, ref) => pins.savedState(c.ctx, c.actor, Number(ref)),
  },
  savedRemove: {
    policy: 'self',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'message_id');
      return { result: pins.removeSaved(c.ctx, c.actor, id), ref: String(id) };
    },
    replay: (c, ref) => pins.savedState(c.ctx, c.actor, Number(ref)),
  },
  reactionAdd: {
    policy: 'message.member',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'message_id');
      const emoji = B<{ emoji: string }>(c).emoji;
      msg.addReaction(c.ctx, c.actor, id, emoji);
      return { result: { message_id: id, emoji: emoji.normalize('NFC') }, ref: `${id}:${emoji.normalize('NFC')}` };
    },
    replay: (_c, ref) => {
      const i = ref.indexOf(':');
      return { message_id: Number(ref.slice(0, i)), emoji: ref.slice(i + 1) };
    },
  },
  reactionRemove: {
    policy: 'message.member',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'message_id');
      const emoji = P<string>(c, 'emoji').normalize('NFC');
      msg.removeReaction(c.ctx, c.actor, id, emoji);
      return { result: { message_id: id, emoji }, ref: `${id}:${emoji}` };
    },
    replay: (_c, ref) => {
      const i = ref.indexOf(':');
      return { message_id: Number(ref.slice(0, i)), emoji: ref.slice(i + 1) };
    },
  },

  unread: { policy: 'self', kind: 'read', run: (c) => ({ channels: ch.unreadList(c.ctx, c.actor, { ...Q<{ channel_ids?: number[]; include_dm: boolean }>(c), hide_voice: !actorSeesVoiceChat(c.actor) }) }) },
  inbox: { policy: 'self', kind: 'read', run: (c) => msg.inbox(c.ctx, c.actor, Q(c)) },
  threadList: { policy: 'self', kind: 'read', run: (c) => msg.threadList(c.ctx, c.actor, Q(c)) },
  threadRead: {
    policy: 'message.member',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'message_id');
      const v = msg.threadRead(c.ctx, c.actor, id, B<{ last_read_reply_id: number }>(c).last_read_reply_id);
      return { result: { root_id: id, last_read_reply_id: v }, ref: String(id) };
    },
    replay: (c, ref) => {
      const r = c.ctx.db.get<{ v: number | null }>('select last_read_reply_id as v from thread_subs where root_id = ? and user_id = ?', Number(ref), c.actor.id);
      return { root_id: Number(ref), last_read_reply_id: r?.v ?? 0 };
    },
  },
  threadSubscribe: {
    policy: 'message.member',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'message_id');
      msg.threadSubscribe(c.ctx, c.actor, id, true);
      return { result: { root_id: id, subscribed: true }, ref: String(id) };
    },
    replay: (c, ref) => ({ root_id: Number(ref), subscribed: msg.isSubscribed(c.ctx, c.actor, Number(ref)) }),
  },
  threadUnsubscribe: {
    policy: 'message.member',
    kind: 'write',
    write: (c) => {
      const id = P<number>(c, 'message_id');
      msg.threadSubscribe(c.ctx, c.actor, id, false);
      return { result: { root_id: id, subscribed: false }, ref: String(id) };
    },
    replay: (c, ref) => ({ root_id: Number(ref), subscribed: msg.isSubscribed(c.ctx, c.actor, Number(ref)) }),
  },

  search: { policy: 'self', kind: 'read', run: (c) => search(c.ctx, c.actor, Q(c)) },
  refMessages: { policy: 'self', kind: 'read', run: (c) => refMessages(c.ctx, c.actor, Q(c)) },

  fileUpload: { policy: 'file.upload', kind: 'special' },
  fileMeta: { policy: 'file.reader', kind: 'read', run: (c) => ({ file: fileView(fileFor(c.ctx.db, c.actor, P(c, 'file_id'))) }) },
  fileGet: { policy: 'file.reader', kind: 'special' },

  prefsGet: { policy: 'self', kind: 'read', run: (c) => ({ prefs: prefsOf(c.ctx.db, c.actor.id) }) },
  prefsUpdate: {
    policy: 'self',
    kind: 'write',
    write: (c) => {
      const cur = prefsOf(c.ctx.db, c.actor.id);
      const next = { ...cur, ...(B<Partial<typeof cur>>(c)) };
      c.ctx.db.run(
        `insert into user_prefs (user_id, enabled, dm, mention, thread_reply) values (?, ?, ?, ?, ?)
         on conflict (user_id) do update set enabled = excluded.enabled, dm = excluded.dm, mention = excluded.mention, thread_reply = excluded.thread_reply`,
        c.actor.id, next.enabled ? 1 : 0, next.dm ? 1 : 0, next.mention ? 1 : 0, next.thread_reply ? 1 : 0,
      );
      return { result: { prefs: next }, ref: c.actor.id };
    },
    replay: (c) => ({ prefs: prefsOf(c.ctx.db, c.actor.id) }),
  },

  statusList: { policy: 'self', kind: 'read', run: (c) => ({ statuses: listStatuses(c.ctx), online_user_ids: c.ctx.sink.onlineUserIds() }) },
  statusSet: {
    policy: 'self',
    kind: 'write',
    write: (c) => ({ result: { status: setStatus(c.ctx, c.actor, B<StatusInput>(c)) }, ref: c.actor.id }),
    replay: (c) => ({ status: statusOf(c.ctx, c.actor.id) }),
  },

  adminStats: {
    policy: 'admin',
    kind: 'read',
    run: (c) => {
      const { ctx } = c;
      const used = filesBytes(ctx);
      const now = ctx.clock.now();
      const recent = ctx.errors.filter((t) => now - t < 86400_000);
      ctx.errors.length = 0;
      ctx.errors.push(...recent);
      const free = diskFree(ctx);
      return {
        server_version: ctx.version,
        uptime_s: Math.floor((now - ctx.startedAt) / 1000),
        connections: ctx.sink.stats(),
        db_bytes: dbBytes(ctx),
        files_bytes: used,
        files_limit_bytes: ctx.config.limits.files_total_bytes,
        files_usage_level: usageLevel(used, ctx.config.limits.files_total_bytes),
        disk_free_bytes: free === Number.MAX_SAFE_INTEGER ? 0 : free,
        last_backup_at: lastBackupAt(ctx),
        cert_expires_at: null,
        recent_error_count: ctx.errors.length,
      };
    },
  },
};

/** 시작할 때: 경로 표의 모든 경로에 처리기와 정책이 있는지, 쓰기 여부가 맞는지 확인한다 */
export function assertPolicies(handlers: Record<string, Handler> = HANDLERS): void {
  const problems: string[] = [];
  for (const [name, route] of Object.entries(ROUTES)) {
    const h = handlers[name];
    if (!h) problems.push(`${name}: 처리기 없음`);
    else if (!(POLICIES as readonly string[]).includes(h.policy)) problems.push(`${name}: 정책 없음`);
    else if (h.kind === 'write' && !route.write) problems.push(`${name}: 쓰기 처리기인데 경로 표는 읽기`);
    else if (h.kind === 'read' && route.write) problems.push(`${name}: 경로 표는 쓰기인데 읽기 처리기`);
    else if (route.auth === 'none' && h.policy !== 'public') problems.push(`${name}: 인증 없는 경로는 public이어야 함`);
    else if (route.auth !== 'none' && h.policy === 'public') problems.push(`${name}: 인증 경로에 public 정책`);
    else if (route.auth === 'admin' && h.policy !== 'admin') problems.push(`${name}: admin 경로에 admin 정책이 아님`);
  }
  for (const name of Object.keys(handlers)) if (!(name in ROUTES)) problems.push(`${name}: 경로 표에 없음`);
  if (problems.length) throw new Error(`경로 정책 선언 오류(서버를 시작하지 않습니다):\n${problems.join('\n')}`);
}

