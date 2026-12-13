import { z } from 'zod';
import { manifest, refresh, rank, type Reader } from '../../../app/src/ai-studio/search/engine';
import { A, cmd } from '../registry/types';
import { buildRef } from '../core/resolve';
import { PtError } from '../core/errors';

export const studioSearch = cmd({
  name: 'studio.search',
  summary: '확정본 문단 키워드 검색 (기본 최신, --build 고정본, --compare 비교 빌드)',
  risk: 'R',
  untrusted: true,
  positional: ['query'],
  args: z.object({
    query: z.string().trim().min(1).max(500),
    build: A.optRef('기준 빌드'),
    compare: A.optRef('비교 빌드'),
  }),
  async run(ctx, a) {
    const me = await ctx.me();
    if (me.status !== 'active' || me.must_change_password)
      throw new PtError('FORBIDDEN', '활성 계정으로 로그인하세요.');
    const scopes = [a.build ? (await buildRef(ctx, a.build)).id : 0];
    if (a.compare) scopes.push((await buildRef(ctx, a.compare)).id);
    const read: Reader = (table, select, after, filter) =>
      ctx.api.select(table, {
        select,
        order: 'id.asc',
        id: after ? 'gt.' + after : undefined,
        limit: '100',
        ...(filter ? { [filter[0]]: 'in.(' + filter[1].join(',') + ')' } : {}),
      });
    const groups = await manifest(read, scopes);
    const index = await refresh(read, groups, new Map());
    if (JSON.stringify(groups) !== JSON.stringify(await manifest(read, scopes)))
      throw new PtError('CONFLICT', '검색 범위가 변경되었습니다. 다시 검색하세요.');
    return {
      data: {
        mode: 'keyword',
        results: groups.map((g, i) => ({ build_id: scopes[i] || null, hits: rank(index, g, a.query) })),
      },
    };
  },
});
