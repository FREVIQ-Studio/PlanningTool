// 이벤트 기록 (설계 7.3): 채널 이벤트는 채널 구성원에게, 사용자 이벤트(target_user_id)는 그 사람에게만.
// 같은 쓰기 트랜잭션에서 events에 넣고, 커밋 뒤에만 허브가 보낸다(설계 7.3 "저장이 끝난 뒤에").
import type { ServerEvent } from '@folio/messenger-protocol';
import type { AppContext } from '../context';
import { iso } from '../util/misc';

type EventType = ServerEvent['t'];
type DataOf<T extends EventType> = Extract<ServerEvent, { t: T }>['d'];

export function emit<T extends EventType>(ctx: AppContext, type: T, channelId: number | null, targetUserId: string | null, data: DataOf<T>): number {
  const now = ctx.clock.now();
  const id = ctx.db.run(
    'insert into events (channel_id, target_user_id, type, data, created_at) values (?, ?, ?, ?, ?)',
    channelId, targetUserId, type, JSON.stringify(data), now,
  ).lastInsertRowid;
  ctx.db.onCommit(() => ctx.sink.publish([id]));
  return id;
}

export interface EventRow {
  id: number;
  channel_id: number | null;
  target_user_id: string | null;
  type: string;
  data: string;
  created_at: number;
}

export function frameOf(e: EventRow): string {
  return `{"id":${e.id},"t":${JSON.stringify(e.type)},"ch":${e.channel_id ?? 'null'},"ts":"${iso(e.created_at)}","d":${e.data}}`;
}

/** 이 사용자가 이 이벤트를 받는가(보낼 때와 재전송할 때 같은 판정, 설계 11.2-5) */
export function canReceive(ctx: AppContext, e: EventRow, userId: string, memberCache?: Map<number, Set<string>>): boolean {
  if (e.target_user_id) return e.target_user_id === userId;
  if (e.channel_id == null) return false;
  let set = memberCache?.get(e.channel_id);
  if (!set) {
    set = new Set(ctx.db.all<{ user_id: string }>('select user_id from channel_members where channel_id = ?', e.channel_id).map((r) => r.user_id));
    memberCache?.set(e.channel_id, set);
  }
  return set.has(userId);
}
