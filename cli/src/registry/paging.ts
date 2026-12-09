// 키셋 페이지네이션 (docs/DESIGN-ai-cli.md 4.5)
import type { Ctx } from '../core/context';
import { decodeCursor, encodeCursor } from '../core/ids';
import { egress } from '../core/usage';
import type { Out } from './types';

const ALL_MAX = 2000;

export interface PageOpts {
  select: string;
  filters?: Record<string, string | undefined>;
  key?: string;               // 정렬·커서 열(단조, 유일). 기본 id
  desc?: boolean;
  limit: number;
  cursor?: string;
  all?: boolean;
}

export async function paged(ctx: Ctx, rel: string, o: PageOpts): Promise<Out> {
  const key = o.key ?? 'id';
  const filters = Object.fromEntries(Object.entries(o.filters ?? {}).filter(([, v]) => v !== undefined));
  const identity = { rel, filters, select: o.select, desc: !!o.desc };
  let after = o.cursor ? decodeCursor(o.cursor, ctx.cmd.name, identity, ctx.api.server) : undefined;
  const rows: Record<string, unknown>[] = [];
  const max = o.all ? ALL_MAX : o.limit;
  let next: string | null = null;
  for (;;) {
    const want = Math.min(o.all ? 200 : o.limit, max - rows.length);
    const q: Record<string, string | undefined> = { select: o.select, ...filters, order: `${key}.${o.desc ? 'desc' : 'asc'}`, limit: String(want + 1) };
    if (after !== undefined) q[key] = `${o.desc ? 'lt' : 'gt'}.${after}`;
    const batch = await ctx.api.select(rel, q);
    const more = batch.length > want;
    rows.push(...batch.slice(0, want));
    after = rows.length ? rows[rows.length - 1][key] : after;
    next = more ? encodeCursor(ctx.cmd.name, identity, ctx.api.server, after) : null;
    if (!o.all || !more) break;
    if (rows.length >= max) {
      ctx.warn(`--all 상한(${ALL_MAX}행)에 닿았습니다. page.next_cursor로 이어서 받으세요.`);
      break;
    }
    egress.checkBulk(next);
  }
  return { data: rows, page: { next_cursor: next, limit: o.limit } };
}
