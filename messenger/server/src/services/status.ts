// 상태: 자리 비움·방해 금지·한 줄 상태. 접속 여부(presence)와 따로 둔다.
// - 사람이 정한 값은 user_status 표에, 자동 자리 비움(idle)은 허브 메모리에만 있다.
// - 만료 시각 하나가 mode와 글을 함께 지운다. 읽을 때도 만료를 보므로 정리(25초마다)가 늦어도 옛 값이 나가지 않는다.
// - 방해 금지 때 알림 창과 소리를 막는 일은 앱이 한다. 서버는 값과 전화 걸기 안내만 맡고 알림함은 그대로 쌓는다.
import type { PresenceStatus, PresenceMode } from '@folio/messenger-protocol';
import type { Actor, AppContext } from '../context';
import { E } from '../util/errors';
import { iso } from '../util/misc';

export interface StatusInput {
  mode: PresenceMode;
  text: string;
  expires_at: string | null;
}

interface Row {
  user_id: string;
  mode: PresenceMode;
  text: string;
  expires_at: number | null;
}

const view = (r: Row, idle: boolean): PresenceStatus => ({ user_id: r.user_id, mode: r.mode, text: r.text, expires_at: r.expires_at === null ? null : iso(r.expires_at), idle });
const none = (userId: string): Row => ({ user_id: userId, mode: 'auto', text: '', expires_at: null });

function rows(ctx: AppContext): Row[] {
  return ctx.db.all<Row>('select user_id, mode, text, expires_at from user_status where expires_at is null or expires_at > ? order by user_id', ctx.clock.now());
}

/** 상태가 있는 사람만(정한 값이 있거나 idle) */
export function listStatuses(ctx: AppContext): PresenceStatus[] {
  const idle = new Set(ctx.sink.idleUserIds?.() ?? []);
  const set = rows(ctx);
  const known = new Set(set.map((r) => r.user_id));
  return [...set.map((r) => view(r, idle.has(r.user_id))), ...[...idle].filter((u) => !known.has(u)).sort().map((u) => view(none(u), true))];
}

export function statusOf(ctx: AppContext, userId: string): PresenceStatus {
  const r = ctx.db.get<Row>('select user_id, mode, text, expires_at from user_status where user_id = ? and (expires_at is null or expires_at > ?)', userId, ctx.clock.now());
  return view(r ?? none(userId), !!ctx.sink.idleUserIds?.().includes(userId));
}

/** 내 상태를 통째로 바꾼다(쓰기 트랜잭션 안) */
export function setStatus(ctx: AppContext, actor: Actor, input: StatusInput): PresenceStatus {
  const now = ctx.clock.now();
  const expires = input.expires_at === null ? null : Date.parse(input.expires_at);
  if (expires !== null && !(expires > now)) throw E.validation([{ path: 'expires_at', message: '만료 시각은 지금보다 뒤여야 합니다.' }]);
  // 한 줄이다: 줄바꿈과 제어 문자는 빈칸으로
  const text = input.text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  if (input.mode === 'auto' && !text) ctx.db.run('delete from user_status where user_id = ?', actor.id);
  else {
    ctx.db.run(
      `insert into user_status (user_id, mode, text, expires_at, updated_at) values (?, ?, ?, ?, ?)
       on conflict (user_id) do update set mode = excluded.mode, text = excluded.text, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
      actor.id, input.mode, text, expires, now,
    );
  }
  const status = statusOf(ctx, actor.id);
  ctx.db.onCommit(() => ctx.sink.userStatus?.([status]));
  return status;
}

/** 만료된 상태를 지우고, 바뀐 사람의 새 상태를 준다 */
export function expireStatuses(ctx: AppContext): PresenceStatus[] {
  const now = ctx.clock.now();
  const due = ctx.db.all<{ user_id: string }>('select user_id from user_status where expires_at <= ?', now);
  if (!due.length) return [];
  ctx.db.run('delete from user_status where expires_at <= ?', now);
  return due.map((r) => statusOf(ctx, r.user_id));
}

/** 이 사람들 가운데 방해 금지 중인 사람과 끝나는 시각 */
export function dndUsers(ctx: AppContext, userIds: string[]): { userId: string; until: number | null }[] {
  const want = new Set(userIds);
  return rows(ctx).filter((r) => r.mode === 'dnd' && want.has(r.user_id)).map((r) => ({ userId: r.user_id, until: r.expires_at }));
}
