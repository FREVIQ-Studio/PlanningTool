// DM 통화 (0.7.1). 1:1 DM과 그룹 DM에서 거는 음성 통화의 신호(걸기·받기·거절·끊기).
// - 음성은 음성 채널과 같은 LiveKit 방(ch-<DM 채널 ID>)을 쓴다. 진행 중인 통화가 있을 때만 DM 음성 입장 토큰을 준다.
// - 통화 상태는 메모리에만 둔다(메신저가 다시 뜨면 사라지고, 앱은 음성 연결이 끊겨 통화를 끝낸다).
// - 바뀔 때마다 DM 구성원에게 일시 이벤트 call.state를 보낸다. 접속 직후에도 진행 중인 통화를 한 번 보낸다(hub).
// - 끝나면 DM에 시스템 메시지로 기록을 남긴다. 아무도 받지 않았으면 부재중 통화로 받는 사람에게 DM 알림을 보낸다.
import { randomUUID } from 'node:crypto';
import type { CallEndReason, CallInfo } from '@folio/messenger-protocol';
import type { Actor, AppContext } from '../context';
import type { Db } from '../db/db';
import { channelFor } from '../authz';
import { ApiError, E } from '../util/errors';
import { iso } from '../util/misc';
import { postSystemMessage } from './messages';
import { dndUsers } from './status';
import { setDmCallCheck, voiceUserIds, watchVoiceRooms } from './voice';

/** 벨이 울리는 시간. 지나면 부재중 통화로 끝난다 */
let ringMs = 45_000;
/** 받은 뒤 이 시간 안에 아무도 음성에 들어오지 않으면 끝낸다(양쪽 연결이 모두 실패한 경우) */
let emptyMs = 60_000;
/** 시험용 */
export function setCallTimers(t: { ringMs?: number; emptyMs?: number }): void {
  if (t.ringMs) ringMs = t.ringMs;
  if (t.emptyMs) emptyMs = t.emptyMs;
}

interface LiveCall {
  id: string;
  channelId: number;
  kind: 'dm' | 'group_dm';
  callerId: string;
  state: 'ringing' | 'active';
  invited: string[];
  declined: Set<string>;
  dnd: string[];
  startedAt: number;
  answeredAt: number | null;
  timer: NodeJS.Timeout | null;
}

const all = new WeakMap<Db, Map<number, LiveCall>>();
function callsOf(db: Db): Map<number, LiveCall> {
  let m = all.get(db);
  if (!m) all.set(db, (m = new Map()));
  return m;
}

function view(c: LiveCall): CallInfo {
  return {
    id: c.id,
    channel_id: c.channelId,
    caller_id: c.callerId,
    state: c.state,
    invited_ids: [...c.invited],
    declined_ids: [...c.declined].sort(),
    started_at: iso(c.startedAt),
    answered_at: c.answeredAt == null ? null : iso(c.answeredAt),
    dnd_ids: [...c.dnd],
  };
}

/** 진행 중인 통화 전부(접속 직후 보낼 때) */
export function liveCalls(db: Db): CallInfo[] {
  return [...(all.get(db)?.values() ?? [])].map(view);
}

export function callOf(db: Db, channelId: number): CallInfo | null {
  const c = all.get(db)?.get(channelId);
  return c ? view(c) : null;
}

setDmCallCheck((ctx, channelId) => callsOf(ctx.db).has(channelId));

function arm(ctx: AppContext, c: LiveCall, ms: number, fn: () => void): void {
  if (c.timer) clearTimeout(c.timer);
  c.timer = setTimeout(() => {
    c.timer = null;
    if (callsOf(ctx.db).get(c.channelId) === c) fn();
  }, ms);
  c.timer.unref();
}

function tell(ctx: AppContext, channelId: number, call: CallInfo | null, reason: CallEndReason | null): void {
  ctx.sink.callState?.(channelId, call, reason);
}

function nameOf(ctx: AppContext, userId: string): string {
  return ctx.db.get<{ display_name: string }>('select display_name from users where id = ?', userId)?.display_name ?? '';
}

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h}시간 ${m}분`;
  if (m) return `${m}분 ${r}초`;
  return `${r}초`;
}

/** 통화 기록 본문. 옛 앱은 그대로 글로 보인다 */
export function recordText(reason: CallEndReason, callerName: string, ms: number): string {
  const who = callerName ? `${callerName}님의 ` : '';
  switch (reason) {
    case 'ended': return `📞 통화 종료 · ${duration(ms)}`;
    case 'declined': return `📞 ${who}통화를 받지 못했습니다(거절)`;
    case 'missed':
    case 'canceled': return `📞 ${who}부재중 통화`;
  }
}

function finish(ctx: AppContext, c: LiveCall, reason: CallEndReason): void {
  const m = callsOf(ctx.db);
  if (m.get(c.channelId) !== c) return;
  m.delete(c.channelId);
  if (c.timer) clearTimeout(c.timer);
  c.timer = null;
  tell(ctx, c.channelId, null, reason);
  const now = ctx.clock.now();
  const text = recordText(reason, nameOf(ctx, c.callerId), now - (c.answeredAt ?? now));
  // 받지 못한 통화는 받을 사람에게 안 읽음과 알림으로 남기고, 그 밖에는 모두 읽은 것으로 둔다
  const missed = reason === 'missed' || reason === 'canceled';
  try {
    postSystemMessage(ctx, c.channelId, c.callerId, text, missed
      ? { notifyIds: c.invited.filter((u) => !c.declined.has(u)) }
      : { readBy: [c.callerId, ...c.invited] });
  } catch (e) {
    ctx.log.warn('call.record_failed', { channel: c.channelId, err: String(e) });
  }
}

interface DmAccess {
  kind: 'dm' | 'group_dm';
  members: string[];
}

function access(ctx: AppContext, actor: Actor, channelId: number): DmAccess {
  if (actor.isAi) throw E.forbidden('forbidden', 'AI 계정은 통화할 수 없습니다.');
  const a = channelFor(ctx.db, actor, channelId);
  if (a.channel.kind !== 'dm' && a.channel.kind !== 'group_dm') throw E.invalid('not_dm_channel', '통화는 DM에서만 걸 수 있습니다.');
  if (a.channel.archived_at != null) throw E.invalid('channel_archived', '보관된 채널입니다.');
  if (!a.member) throw E.forbidden('not_member', '채널에 먼저 참여하세요.');
  if (!ctx.config.voice || !ctx.config.voiceSecret) throw new ApiError('PT503', 'voice_unavailable', '이 서버에는 음성 기능이 켜져 있지 않습니다.');
  // 사람·활성 구성원만(AI는 통화하지 않는다)
  const members = ctx.db.all<{ user_id: string }>(
    `select m.user_id from channel_members m join users u on u.id = m.user_id
     where m.channel_id = ? and u.is_ai = 0 and u.deleted = 0 and u.status = 'active' order by m.user_id`,
    channelId,
  ).map((r) => r.user_id);
  return { kind: a.channel.kind, members };
}

/** 받을 사람이 모두 방해 금지 중일 때의 안내. 옛 앱은 이 글을 그대로 보인다 */
function dndError(ctx: AppContext, dnd: { userId: string; until: number | null }[]): ApiError {
  const one = dnd.length === 1 ? dnd[0]! : null;
  const who = one ? `${nameOf(ctx, one.userId)}님이` : '받을 사람이 모두';
  // 언제까지인지는 모두 끝나는 시각을 알 때만
  const until = dnd.every((d) => d.until !== null) ? Math.max(...dnd.map((d) => d.until!)) : null;
  return new ApiError('PT409', 'callee_dnd', `${who} 방해 금지 중입니다.`, { user_ids: dnd.map((d) => d.userId), until: until === null ? null : iso(until) });
}

/**
 * 걸기. 이미 진행 중이면 그 통화를 돌려준다(그룹 통화에 나중에 들어오기).
 * 받을 사람이 모두 방해 금지 중이면 먼저 알리고(callee_dnd), force일 때만 건다
 */
export function startCall(ctx: AppContext, actor: Actor, channelId: number, force = false): { call: CallInfo | null } {
  const a = access(ctx, actor, channelId);
  const m = callsOf(ctx.db);
  const cur = m.get(channelId);
  if (cur) {
    // 벨이 울리는 사람이 걸면 받은 것으로 친다(서로 동시에 건 경우)
    if (cur.state === 'ringing' && cur.callerId !== actor.id) return answerCall(ctx, actor, channelId);
    return { call: view(cur) };
  }
  const invited = a.members.filter((u) => u !== actor.id);
  if (!invited.length) throw E.invalid('no_one_to_call', '통화할 상대가 없습니다.');
  const dnd = dndUsers(ctx, invited);
  if (dnd.length === invited.length && !force) throw dndError(ctx, dnd);
  const c: LiveCall = {
    id: randomUUID(),
    channelId,
    kind: a.kind,
    callerId: actor.id,
    state: 'ringing',
    invited,
    declined: new Set(),
    dnd: dnd.map((d) => d.userId),
    startedAt: ctx.clock.now(),
    answeredAt: null,
    timer: null,
  };
  m.set(channelId, c);
  arm(ctx, c, ringMs, () => {
    // 그룹 통화에서 건 사람이 아직 방에 있으면 계속 둔다(다른 사람이 나중에 들어올 수 있다)
    finish(ctx, c, 'missed');
  });
  tell(ctx, channelId, view(c), null);
  ctx.log.info('call.start', { channel: channelId, kind: a.kind, invited: invited.length });
  return { call: view(c) };
}

/** 받기 */
export function answerCall(ctx: AppContext, actor: Actor, channelId: number): { call: CallInfo | null } {
  access(ctx, actor, channelId);
  const c = callsOf(ctx.db).get(channelId);
  if (!c) throw E.invalid('call_not_found', '통화가 이미 끝났습니다.');
  c.declined.delete(actor.id);
  if (c.state === 'ringing') {
    if (actor.id === c.callerId) return { call: view(c) };
    c.state = 'active';
    c.answeredAt = ctx.clock.now();
  }
  if (!c.invited.includes(actor.id) && actor.id !== c.callerId) c.invited = [...c.invited, actor.id].sort();
  arm(ctx, c, emptyMs, () => {
    if (!voiceUserIds(ctx.db, channelId).length) finish(ctx, c, 'ended');
  });
  tell(ctx, channelId, view(c), null);
  return { call: view(c) };
}

/** 거절. 받을 사람이 모두 거절하면 끝난다. 건 사람이 부르면 끊기와 같다 */
export function declineCall(ctx: AppContext, actor: Actor, channelId: number): { call: CallInfo | null } {
  access(ctx, actor, channelId);
  const c = callsOf(ctx.db).get(channelId);
  if (!c) return { call: null };
  if (actor.id === c.callerId) return endCall(ctx, actor, channelId);
  if (c.state === 'active') return { call: view(c) }; // 이미 다른 사람이 받았다. 나는 들어가지 않으면 된다
  c.declined.add(actor.id);
  if (c.invited.every((u) => c.declined.has(u))) {
    finish(ctx, c, 'declined');
    return { call: null };
  }
  tell(ctx, channelId, view(c), null);
  return { call: view(c) };
}

/** 끊기. 받기 전에 건 사람이 끊으면 부재중, 1:1 통화는 한 사람이 끊으면 끝난다. 그룹 통화는 방이 비면 끝난다 */
export function endCall(ctx: AppContext, actor: Actor, channelId: number): { call: CallInfo | null } {
  access(ctx, actor, channelId);
  const c = callsOf(ctx.db).get(channelId);
  if (!c) return { call: null };
  if (c.state === 'ringing') {
    if (actor.id === c.callerId) {
      finish(ctx, c, 'canceled');
      return { call: null };
    }
    return declineCall(ctx, actor, channelId);
  }
  const inRoom = voiceUserIds(ctx.db, channelId).filter((u) => u !== actor.id);
  if (c.kind === 'dm' || inRoom.length === 0) {
    finish(ctx, c, 'ended');
    return { call: null };
  }
  return { call: view(c) };
}

/** 음성 방 참여자가 바뀜: 통화가 끝났는지 본다 */
watchVoiceRooms((ctx, channelId, prev, next) => {
  const c = callsOf(ctx.db).get(channelId);
  if (!c) return;
  if (c.state === 'ringing') {
    // 건 사람이 받기 전에 방에서 나갔다(앱 종료·연결 끊김)
    if (prev.includes(c.callerId) && !next.includes(c.callerId)) finish(ctx, c, 'canceled');
    return;
  }
  if (c.kind === 'dm' ? prev.length >= 2 && next.length < 2 : prev.length > 0 && next.length === 0) finish(ctx, c, 'ended');
});

/** 메신저를 끄기 전에(시험) */
export function clearCalls(db: Db): void {
  const m = all.get(db);
  if (!m) return;
  for (const c of m.values()) if (c.timer) clearTimeout(c.timer);
  m.clear();
}
