// 검색 (설계 6.4). 권한은 질의 안에서 건다: 내가 구성원인 채널과 조인한다(가져온 뒤 거르지 않는다).
// 두 글자 이상 낱말은 FTS5 두 글자 조각 구문, 한 글자 낱말은 최근 1년 안에서 LIKE.
import type { Actor, AppContext } from '../context';
import { E } from '../util/errors';
import { messageViews, type MessageRow } from './views';
import { likeEscape, planSearch } from './text';

const ONE_YEAR_MS = 365 * 86400_000;

export function search(ctx: AppContext, actor: Actor, q: { q: string; channel_id?: number; include_dm: boolean; cursor?: string; limit: number }) {
  const retry = ctx.limiter.search.hit(actor.id);
  if (retry !== null) throw E.rate(retry);
  const { db } = ctx;
  const plan = planSearch(q.q);
  if (!plan.match && plan.likes.length === 0) return { hits: [], next_cursor: null };
  let before = Number.MAX_SAFE_INTEGER;
  if (q.cursor) {
    if (!/^\d+$/.test(q.cursor)) throw E.validation([{ path: 'cursor', message: '커서가 올바르지 않습니다.' }]);
    before = Number(q.cursor);
  }
  const where: string[] = [
    'msg.deleted_at is null',
    'msg.id < ?',
    'msg.channel_id in (select channel_id from channel_members where user_id = ?)',
  ];
  const params: (string | number)[] = [before, actor.id];
  if (!q.include_dm) where.push("c.kind in ('public','private')");
  if (q.channel_id !== undefined) {
    where.push('msg.channel_id = ?');
    params.push(q.channel_id);
  }
  for (const l of plan.likes) {
    where.push("msg.search_text like ? escape '\\'");
    params.push(`%${likeEscape(l)}%`);
  }
  let sql: string;
  if (plan.match) {
    sql = `select msg.*, c.name as c_name, c.kind as c_kind from message_fts f
           join messages msg on msg.id = f.rowid join channels c on c.id = msg.channel_id
           where message_fts match ? and ${where.join(' and ')}
           order by f.rowid desc limit ?`;
    params.unshift(plan.match);
  } else {
    where.push('msg.created_at > ?');
    params.push(ctx.clock.now() - ONE_YEAR_MS);
    sql = `select msg.*, c.name as c_name, c.kind as c_kind from messages msg join channels c on c.id = msg.channel_id
           where ${where.join(' and ')} order by msg.id desc limit ?`;
  }
  params.push(q.limit + 1);
  const rows = db.all<MessageRow & { c_name: string | null; c_kind: 'public' | 'private' | 'dm' | 'group_dm' }>(sql, ...params);
  const page = rows.slice(0, q.limit);
  const views = messageViews(db, page);
  const last = page[page.length - 1];
  return {
    hits: page.map((r, i) => ({ message: views[i]!, channel_name: r.c_name, channel_kind: r.c_kind })),
    next_cursor: rows.length > q.limit && last ? String(last.id) : null,
  };
}
