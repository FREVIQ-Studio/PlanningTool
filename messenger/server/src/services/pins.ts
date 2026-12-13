// 채널 메시지 고정과 개인 저장함 (messenger-design 6.7).
// - 고정은 채널의 것: 구성원이면 누구나 고정하고, 푸는 것은 고정한 사람·글쓴이·채널 소유자·관리자(authz 'message.unpin')
// - 저장은 그 사람의 것: 목록·이벤트 모두 본인에게만 간다. 남이 저장했는지는 관리자도 볼 수 없다
import { LIMITS } from '@folio/messenger-protocol';
import type { Actor, AppContext } from '../context';
import { authorize, messageFor, readableChannelFor } from '../authz';
import { E } from '../util/errors';
import { iso } from '../util/misc';
import { emit } from './events';
import { messageViews, type ChannelRow, type MessageRow } from './views';

export interface PinRow {
  message_id: number;
  channel_id: number;
  pinned_by: string;
  pinned_at: number;
}

const pinOf = (ctx: AppContext, id: number) => ctx.db.get<PinRow>('select * from pins where message_id = ?', id);
const pinCount = (ctx: AppContext, channelId: number) => ctx.db.get<{ n: number }>('select count(*) as n from pins where channel_id = ?', channelId)!.n;

export function pinState(ctx: AppContext, messageId: number, channelId: number) {
  const p = pinOf(ctx, messageId);
  return { message_id: messageId, channel_id: channelId, pinned: !!p, pinned_at: p ? iso(p.pinned_at) : null, pin_count: pinCount(ctx, channelId) };
}

/** 고정한 글(최근에 고정한 것부터). 한 채널 50개까지라 나눠 읽지 않는다 */
export function listPins(ctx: AppContext, actor: Actor, channelId: number) {
  readableChannelFor(ctx.db, actor, channelId);
  const rows = ctx.db.all<MessageRow & { p_by: string; p_at: number }>(
    `select msg.*, p.pinned_by as p_by, p.pinned_at as p_at from pins p join messages msg on msg.id = p.message_id
     where p.channel_id = ? and msg.deleted_at is null order by p.pinned_at desc, p.message_id desc`,
    channelId,
  );
  const views = messageViews(ctx.db, rows);
  return { pins: rows.map((r, i) => ({ message: views[i]!, pinned_by: r.p_by, pinned_at: iso(r.p_at) })), max: LIMITS.pinsPerChannelMax };
}

export function addPin(ctx: AppContext, actor: Actor, messageId: number) {
  const a = messageFor(ctx.db, actor, messageId);
  if (a.message.deleted_at != null) throw E.notFound('메시지를 찾을 수 없습니다.');
  authorize(actor, 'message.pin', a);
  if (a.message.kind !== 'user') throw E.invalid('not_pinnable', '안내 메시지는 고정할 수 없습니다.');
  if (!pinOf(ctx, messageId)) {
    if (pinCount(ctx, a.channel.id) >= LIMITS.pinsPerChannelMax) {
      throw E.invalid('pin_limit', `한 채널에 ${LIMITS.pinsPerChannelMax}개까지 고정할 수 있습니다. 오래된 고정을 먼저 푸세요.`);
    }
    const now = ctx.clock.now();
    ctx.db.run('insert into pins (message_id, channel_id, pinned_by, pinned_at) values (?, ?, ?, ?)', messageId, a.channel.id, actor.id, now);
    emit(ctx, 'pin.added', a.channel.id, null, {
      message_id: messageId, channel_id: a.channel.id, thread_root_id: a.message.thread_root_id, user_id: actor.id, pinned_at: iso(now), pin_count: pinCount(ctx, a.channel.id),
    });
  }
  return pinState(ctx, messageId, a.channel.id);
}

export function removePin(ctx: AppContext, actor: Actor, messageId: number) {
  const a = messageFor(ctx.db, actor, messageId);
  const pin = pinOf(ctx, messageId);
  if (pin) {
    authorize(actor, 'message.unpin', { ...a, pin });
    const own = pin.pinned_by === actor.id || a.message.user_id === actor.id || a.member?.role === 'owner';
    if (!own && a.channel.kind !== 'dm' && a.channel.kind !== 'group_dm') {
      ctx.db.run('insert into audit_log (actor, action, target, route, created_at) values (?, ?, ?, ?, ?)',
        actor.id, 'message.unpin_as_admin', String(messageId), 'pins.remove', ctx.clock.now());
    }
    dropPin(ctx, actor.id, a.message);
  }
  return pinState(ctx, messageId, a.channel.id);
}

function dropPin(ctx: AppContext, byId: string, m: MessageRow): void {
  if (ctx.db.run('delete from pins where message_id = ?', m.id).changes === 0) return;
  emit(ctx, 'pin.removed', m.channel_id, null, {
    message_id: m.id, channel_id: m.channel_id, thread_root_id: m.thread_root_id, user_id: byId, pin_count: pinCount(ctx, m.channel_id),
  });
}

/** 메시지를 지울 때: 고정을 풀고 모든 사람의 저장함에서 뺀다 */
export function forgetMessage(ctx: AppContext, actor: Actor, m: MessageRow): void {
  dropPin(ctx, actor.id, m);
  for (const r of ctx.db.all<{ user_id: string }>('select user_id from saved_messages where message_id = ?', m.id)) {
    emit(ctx, 'saved.removed', null, r.user_id, { message_id: m.id });
  }
  ctx.db.run('delete from saved_messages where message_id = ?', m.id);
}

// ── 개인 저장함 ─────────────────────────────────────

export const savedIds = (ctx: AppContext, userId: string): number[] =>
  ctx.db.all<{ message_id: number }>('select message_id from saved_messages where user_id = ? order by message_id', userId).map((r) => r.message_id);

export function savedState(ctx: AppContext, actor: Actor, messageId: number) {
  const r = ctx.db.get<{ saved_at: number }>('select saved_at from saved_messages where user_id = ? and message_id = ?', actor.id, messageId);
  return { message_id: messageId, saved: !!r, saved_at: r ? iso(r.saved_at) : null };
}

export function addSaved(ctx: AppContext, actor: Actor, messageId: number) {
  const a = messageFor(ctx.db, actor, messageId);
  if (a.message.deleted_at != null) throw E.notFound('메시지를 찾을 수 없습니다.');
  if (!savedState(ctx, actor, messageId).saved) {
    const n = ctx.db.get<{ n: number }>('select count(*) as n from saved_messages where user_id = ?', actor.id)!.n;
    if (n >= LIMITS.savedPerUserMax) throw E.invalid('saved_limit', `저장함에는 ${LIMITS.savedPerUserMax}개까지 담을 수 있습니다.`);
    const now = ctx.clock.now();
    ctx.db.run('insert into saved_messages (user_id, message_id, saved_at) values (?, ?, ?)', actor.id, messageId, now);
    emit(ctx, 'saved.added', null, actor.id, { message_id: messageId, saved_at: iso(now) });
  }
  return savedState(ctx, actor, messageId);
}

/** 내 저장만 지운다. 채널에서 나가 이제 읽을 수 없는 글도 지울 수 있다(없으면 그대로 성공) */
export function removeSaved(ctx: AppContext, actor: Actor, messageId: number) {
  const r = ctx.db.run('delete from saved_messages where user_id = ? and message_id = ?', actor.id, messageId);
  if (r.changes) emit(ctx, 'saved.removed', null, actor.id, { message_id: messageId });
  return savedState(ctx, actor, messageId);
}

/** 최근에 저장한 것부터. 지금 구성원인 채널의 글만 보인다(나간 채널의 글은 다시 들어가면 보인다) */
export function listSaved(ctx: AppContext, actor: Actor, q: { cursor?: string; limit: number; include_dm: boolean }) {
  let after: { at: number; id: number } | null = null;
  if (q.cursor) {
    const m = /^(\d+):(\d+)$/.exec(q.cursor);
    if (!m) throw E.validation([{ path: 'cursor', message: '커서가 올바르지 않습니다.' }]);
    after = { at: Number(m[1]), id: Number(m[2]) };
  }
  const rows = ctx.db.all<MessageRow & { s_at: number; c_name: string | null; c_kind: ChannelRow['kind'] }>(
    `select msg.*, s.saved_at as s_at, c.name as c_name, c.kind as c_kind
     from saved_messages s
     join messages msg on msg.id = s.message_id
     join channels c on c.id = msg.channel_id
     join channel_members cm on cm.channel_id = c.id and cm.user_id = s.user_id
     where s.user_id = ? and msg.deleted_at is null
       ${q.include_dm ? '' : "and c.kind in ('public','private')"}
       ${after ? 'and (s.saved_at < ? or (s.saved_at = ? and s.message_id < ?))' : ''}
     order by s.saved_at desc, s.message_id desc limit ?`,
    actor.id, ...(after ? [after.at, after.at, after.id] : []), q.limit + 1,
  );
  const page = rows.slice(0, q.limit);
  const views = messageViews(ctx.db, page);
  const last = page[page.length - 1];
  return {
    items: page.map((r, i) => ({ message: views[i]!, channel_name: r.c_name, channel_kind: r.c_kind, saved_at: iso(r.s_at) })),
    next_cursor: rows.length > q.limit && last ? `${last.s_at}:${last.id}` : null,
  };
}
