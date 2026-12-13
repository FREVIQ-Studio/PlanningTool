// 언급된 대화: 공유 코드(DOC-12, ISSUE-5 …)를 인용한 메시지 (refs 표는 메시지를 쓰고 고칠 때 맞춘다).
// 권한은 검색처럼 질의 안에서 건다: 내가 구성원인 채널만 세고 보여 준다. DM은 include_dm일 때만.
import type { Actor, AppContext } from '../context';
import { E } from '../util/errors';
import { messageViews, type MessageRow } from './views';

export interface RefQuery {
  kind: 'doc' | 'item' | 'issue' | 'build';
  target: string;
  version?: number;
  include_dm: boolean;
  cursor?: string;
  limit: number;
}

export function refMessages(ctx: AppContext, actor: Actor, q: RefQuery) {
  const retry = ctx.limiter.refs.hit(actor.id);
  if (retry !== null) throw E.rate(retry);
  if ((q.kind === 'build') !== q.target.includes('.')) throw E.validation([{ path: 'target', message: '종류에 맞는 대상이 아닙니다.' }]);
  let before: number | null = null;
  if (q.cursor) {
    if (!/^\d+$/.test(q.cursor)) throw E.validation([{ path: 'cursor', message: '커서가 올바르지 않습니다.' }]);
    before = Number(q.cursor);
  }
  const { db } = ctx;
  const target = q.target.toLowerCase();
  // 한 메시지가 여러 버전을 인용해도 한 번만 나오게 in (select …)으로 묶는다
  const from = `from messages msg join channels c on c.id = msg.channel_id
    where msg.id in (select message_id from refs where kind = ? and target = ?${q.version === undefined ? '' : ' and version = ?'})
      and msg.deleted_at is null
      and msg.channel_id in (select channel_id from channel_members where user_id = ?)
      ${q.include_dm ? '' : "and c.kind in ('public','private')"}`;
  const params: (string | number)[] = [q.kind, target, ...(q.version === undefined ? [] : [q.version]), actor.id];
  const total = db.get<{ n: number }>(`select count(*) as n ${from}`, ...params)!.n;
  const rows = db.all<MessageRow & { c_name: string | null; c_kind: 'public' | 'private' | 'dm' | 'group_dm' }>(
    `select msg.*, c.name as c_name, c.kind as c_kind ${from}${before === null ? '' : ' and msg.id < ?'} order by msg.id desc limit ?`,
    ...params, ...(before === null ? [] : [before]), q.limit + 1,
  );
  const page = rows.slice(0, q.limit);
  const views = messageViews(db, page);
  const last = page[page.length - 1];
  return {
    hits: page.map((r, i) => ({
      message: views[i]!,
      channel_name: r.c_name,
      channel_kind: r.c_kind,
      versions: db.all<{ version: number }>('select version from refs where message_id = ? and kind = ? and target = ? and version > 0 order by version', r.id, q.kind, target).map((x) => x.version),
    })),
    total,
    next_cursor: rows.length > q.limit && last ? String(last.id) : null,
  };
}
