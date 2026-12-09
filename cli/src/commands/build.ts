// 8.3 빌드, 8.4 카테고리, 8.5 빌드 항목
import { z } from 'zod';
import { compareBuilds, patchNotesMarkdown, type VersionNote } from '../../../app/src/lib/buildCompare';
import type { BuildItem } from '../../../app/src/lib/types';
import { PtError, usage } from '../core/errors';
import { buildRef, docId, docRow, itemId, plainId, revRow } from '../core/resolve';
import type { Ctx } from '../core/context';
import { paged } from '../registry/paging';
import { A, cmd } from '../registry/types';

const ITEM_COLS = 'id,build_id,build_name,category_id,category_name,title,discipline,kind,status,scope_note,document_id,document_title,document_kind,pinned_revision_id,pinned_version_no,latest_published_rev_id,latest_version_no,is_outdated,sort_order,updated_at,updated_by_name,is_ai_author';
const DISC = z.enum(['planning', 'dev', 'art3d', 'common']);
const ITEM_STATUS = z.enum(['todo', 'in_progress', 'done', 'dropped']);

async function itemRow(ctx: Ctx, ref: string) {
  const id = itemId(ref);
  return ctx.api.one<BuildItem & { is_outdated: boolean }>('v_build_items', { select: '*', id: `eq.${id}` }, `빌드 항목 ITEM-${id}`);
}

async function categoryRef(ctx: Ctx, buildId: number, ref: string): Promise<{ id: number; name: string; build_id: number }> {
  if (/^#?\d+$/.test(ref)) return ctx.api.one('categories', { select: 'id,name,build_id', id: `eq.${ref.replace('#', '')}`, build_id: `eq.${buildId}` }, `카테고리 ${ref}`);
  const rows = await ctx.api.select<{ id: number; name: string; build_id: number }>('categories', { select: 'id,name,build_id', build_id: `eq.${buildId}`, name: `eq.${ref}` });
  if (!rows.length) throw new PtError('NOT_FOUND', `이 빌드에 카테고리 '${ref}'이(가) 없습니다.`);
  return rows[0];
}

async function buildItems(ctx: Ctx, buildId: number): Promise<BuildItem[]> {
  return ctx.api.select<BuildItem>('v_build_items', { select: '*', build_id: `eq.${buildId}`, order: 'category_sort_order.asc,sort_order.asc,id.asc', limit: '2000' });
}

const dateOrNull = (v: string | undefined) => (v === undefined ? undefined : v === 'none' ? null : v);

export const buildCommands = [
  // ── 빌드 ──
  cmd({
    name: 'build.list', summary: '빌드 목록', risk: 'R',
    args: z.object({ status: A.list('planned,active,done,archived'), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      return paged(ctx, 'builds', {
        select: 'id,name,title,status,start_date,target_date,first_done_at,closed_at,updated_at', desc: true,
        filters: { status: a.status?.length ? `in.(${a.status.join(',')})` : undefined }, limit: a.limit, cursor: a.cursor, all: a.all,
      });
    },
  }),
  cmd({
    name: 'build.get', summary: '빌드와 카테고리·항목(고정 확정본 포함)', risk: 'R', positional: ['target'],
    args: z.object({ target: A.ref('빌드 이름 또는 ID') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.target);
      const [build] = await ctx.api.select('builds', { select: '*', id: `eq.${b.id}` });
      const categories = await ctx.api.select('categories', { select: 'id,name,sort_order', build_id: `eq.${b.id}`, order: 'sort_order.asc,id.asc' });
      const items = await ctx.api.select('v_build_items', { select: ITEM_COLS, build_id: `eq.${b.id}`, order: 'category_sort_order.asc,sort_order.asc,id.asc', limit: '2000' });
      return { data: { build, categories, items } };
    },
  }),
  cmd({
    name: 'build.create', summary: '빌드 만들기', risk: 'W', cap: 'build.write', human: 'editor',
    positional: ['name'],
    args: z.object({ name: z.string().min(1).describe('빌드 이름(예: 0.0.5)'), title: z.string().optional(), description: z.string().optional(), target_date: A.date('목표일').optional(), copy_categories_from: A.optRef('카테고리를 복사할 빌드') }),
    async run(ctx, a) {
      const from = a.copy_categories_from ? (await buildRef(ctx, a.copy_categories_from)).id : null;
      const id = await ctx.write<number>('create_build', { p_name: a.name, p_title: a.title ?? null, p_description: a.description ?? '', p_target_date: a.target_date ?? null, p_copy_categories_from: from });
      return { data: { id, name: a.name } };
    },
  }),
  cmd({
    name: 'build.update', summary: '빌드 제목·설명·시작일·목표일', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('빌드'), title: z.string().optional(), description: z.string().optional(), start_date: A.optDate('시작일'), target_date: A.optDate('목표일') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.target);
      const p: Record<string, unknown> = { id: b.id };
      if (a.title !== undefined) p.title = a.title;
      if (a.description !== undefined) p.description = a.description;
      if (a.start_date !== undefined) p.start_date = dateOrNull(a.start_date);
      if (a.target_date !== undefined) p.target_date = dateOrNull(a.target_date);
      if (Object.keys(p).length === 1) throw usage('바꿀 필드를 하나 이상 주세요.');
      await ctx.write('update_build_v2', { p }, { target: `BUILD-${b.name}` });
      return { data: { id: b.id, ...p } };
    },
  }),
  cmd({
    name: 'build.rename', summary: '빌드 이름 바꾸기', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target', 'name'],
    args: z.object({ target: A.ref('빌드'), name: z.string().min(1), reason: A.reasonReq }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.target);
      await ctx.write('rename_build', { p_id: b.id, p_name: a.name, p_reason: a.reason }, { target: `BUILD-${b.name}` });
      return { data: { id: b.id, from: b.name, name: a.name } };
    },
  }),
  cmd({
    name: 'build.status', summary: '빌드 상태 바꾸기(되돌리기·보관·재완료는 admin)', risk: 'D', cap: 'build.close', human: 'editor/admin', positional: ['target', 'status'],
    args: z.object({ target: A.ref('빌드'), status: z.enum(['planned', 'active', 'done', 'archived']), reason: A.reason }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.target);
      const r = await ctx.write('set_build_status', { p_id: b.id, p_status: a.status, p_reason: a.reason ?? null }, { summary: `빌드 ${b.name}: ${b.status} → ${a.status}`, target: `BUILD-${b.name}` });
      return { data: r ?? { id: b.id, status: a.status } };
    },
  }),
  cmd({
    name: 'build.close', summary: '빌드 완료·보관(미완료 이슈는 백로그 또는 다음 빌드로)', risk: 'D', cap: 'build.close', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('빌드'), status: z.enum(['done', 'archived']).default('done'), open_issues: z.enum(['backlog', 'next']).default('backlog'), next_build: A.optRef('다음 빌드(open_issues=next)'), reason: A.reasonReq }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.target);
      const next = a.next_build ? (await buildRef(ctx, a.next_build)).id : null;
      if (a.open_issues === 'next' && !next) throw usage('--open-issues next에는 --next-build가 필요합니다.');
      const r = await ctx.write('close_build_v2', { p_build_id: b.id, p_status: a.status, p_reason: a.reason, p_open_issues: a.open_issues, p_next_build_id: next }, { summary: `빌드 ${b.name}을(를) ${a.status}로 닫습니다. 미완료 이슈 → ${a.open_issues}`, target: `BUILD-${b.name}` });
      return { data: r };
    },
  }),
  cmd({
    name: 'build.delete', summary: '빌드 삭제(admin)', risk: 'D', cap: 'build.close', human: 'admin', positional: ['target'],
    args: z.object({ target: A.ref('빌드'), reason: A.reasonReq }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.target);
      const impact = await ctx.api.read('get_delete_impact', { p_type: 'build', p_id: b.id });
      ctx.dryPlan({ impact });
      const r = await ctx.write('delete_build_v2', { p_id: b.id, p_reason: a.reason }, { summary: `빌드 ${b.name} 삭제. 영향: ${JSON.stringify(impact)}`, target: `BUILD-${b.name}` });
      return { data: { deleted: b.id, impact, result: r } };
    },
  }),
  cmd({
    name: 'build.carry-over', summary: '미완료 항목 이관', risk: 'D', cap: 'build.bulk', human: 'editor', positional: ['source', 'target'],
    args: z.object({ source: A.ref('원본 빌드'), target: A.ref('대상 빌드'), items: A.list('이관할 항목(ITEM-1,ITEM-2). 생략하면 미완료 전부'), repin_latest: A.bool('최신 확정본으로 다시 고정'), reason: A.reason }),
    async run(ctx, a) {
      const s = await buildRef(ctx, a.source), t = await buildRef(ctx, a.target);
      const ids = a.items?.map(itemId) ?? null;
      const r = await ctx.write('carry_over_items', { p_source_build_id: s.id, p_target_build_id: t.id, p_item_ids: ids, p_repin_latest: !!a.repin_latest, p_reason: a.reason ?? null }, { summary: `${s.name} → ${t.name} 이관(${ids ? `${ids.length}개` : '미완료 전부'})` });
      return { data: r };
    },
  }),
  cmd({
    name: 'build.repin-latest', summary: '새 확정본이 있는 항목의 고정 버전을 한 번에 갱신', risk: 'D', cap: 'build.bulk', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('빌드'), reason: A.reasonReq }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.target);
      if (b.status === 'done' || b.status === 'archived') throw new PtError('INVALID', '완료·보관 빌드의 고정 버전은 바꾸지 않습니다.');
      const items = (await buildItems(ctx, b.id)).filter((i) => (i as BuildItem & { is_outdated: boolean }).is_outdated && i.latest_published_rev_id);
      const done: number[] = [], skipped: Array<{ id: number; reason: string }> = [];
      for (const i of items) {
        try {
          await ctx.write('repin_item', { p_item_id: i.id, p_revision_id: i.latest_published_rev_id, p_expected_revision_id: i.pinned_revision_id, p_reason: a.reason },
            { summary: `빌드 ${b.name}의 항목 ${items.length}개를 최신 확정본으로 다시 고정합니다.`, target: `ITEM-${i.id}` });
          done.push(i.id);
        } catch (e) {
          if (e instanceof PtError && (e.code === 'CONFLICT' || e.code === 'INVALID')) skipped.push({ id: i.id, reason: e.message });
          else throw e;
        }
      }
      return { data: { build: b.name, repinned: done, skipped } };
    },
  }),
  cmd({
    name: 'build.compare', summary: '두 빌드 비교(추가·삭제·버전 변경·갱신 필요)', risk: 'R', positional: ['base', 'target'],
    args: z.object({ base: A.ref('기준 빌드'), target: A.ref('대상 빌드') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.base), t = await buildRef(ctx, a.target);
      const cmp = compareBuilds(await buildItems(ctx, b.id), await buildItems(ctx, t.id));
      const brief = (i: BuildItem) => ({ id: i.id, title: i.title, document_id: i.document_id, pinned_version_no: i.pinned_version_no });
      return { data: {
        base: b.name, target: t.name,
        added: cmp.added.map(brief), removed: cmp.removed.map(brief),
        changed: cmp.changed.map((p) => ({ item: brief(p.target), from: p.base.pinned_version_no, to: p.target.pinned_version_no })),
        outdated: cmp.outdated.map(brief),
        ...Object.fromEntries(Object.entries(cmp).filter(([k]) => !['added', 'removed', 'changed', 'outdated'].includes(k))),
      } };
    },
  }),
  cmd({
    name: 'build.patch-notes', summary: '두 빌드 사이 패치 노트(마크다운)', risk: 'R', untrusted: true, positional: ['base', 'target'],
    args: z.object({ base: A.ref('기준 빌드'), target: A.ref('대상 빌드') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.base), t = await buildRef(ctx, a.target);
      const cmp = compareBuilds(await buildItems(ctx, b.id), await buildItems(ctx, t.id));
      const docs = [...new Set(cmp.changed.flatMap((p) => p.target.document_id ? [p.target.document_id] : []))];
      const notes = docs.length ? await ctx.api.select<VersionNote>('doc_revisions', { select: 'id,document_id,version_no,publish_note,title', document_id: `in.(${docs.join(',')})`, version_no: 'not.is.null', order: 'version_no.asc' }) : [];
      return { data: { markdown: patchNotesMarkdown(b.name, t.name, cmp, notes) } };
    },
  }),
  cmd({
    name: 'build.export', summary: '빌드 내보내기(항목·고정 확정본 본문)', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ target: A.ref('빌드') }),
    async run(ctx, a) {
      const { egress } = await import('../core/usage');
      egress.checkBulk();
      const b = await buildRef(ctx, a.target);
      return { data: await ctx.api.read('get_build_export', { p_build_id: b.id }) };
    },
  }),
  cmd({
    name: 'build.dashboard', summary: '빌드 대시보드(추이·레인 A 집계·이슈 통계)', risk: 'R', positional: ['target'],
    args: z.object({ target: A.ref('빌드') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.target);
      const [series, counts, issues] = await Promise.all([
        ctx.api.read('get_dashboard_series', { p_build_id: b.id }),
        ctx.api.read('get_lane_a_counts', { p_build_id: b.id }),
        ctx.api.read('get_issue_stats', { p_build_id: b.id }),
      ]);
      return { data: { build: b, series, counts, issues } };
    },
  }),

  // ── 카테고리 ──
  cmd({
    name: 'category.list', summary: '빌드의 카테고리', risk: 'R', positional: ['build'],
    args: z.object({ build: A.ref('빌드') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      return { data: await ctx.api.select('categories', { select: 'id,name,sort_order,created_at', build_id: `eq.${b.id}`, order: 'sort_order.asc,id.asc' }) };
    },
  }),
  cmd({
    name: 'category.create', summary: '카테고리 만들기', risk: 'W', cap: 'build.write', human: 'editor', positional: ['build', 'name'],
    args: z.object({ build: A.ref('빌드'), name: z.string().min(1) }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      const id = await ctx.write<number>('create_category', { p_build_id: b.id, p_name: a.name });
      return { data: { id, build_id: b.id, name: a.name } };
    },
  }),
  cmd({
    name: 'category.rename', summary: '카테고리 이름 바꾸기', risk: 'W', cap: 'build.write', human: 'editor', positional: ['build', 'category', 'name'],
    args: z.object({ build: A.ref('빌드'), category: A.ref('카테고리 이름 또는 ID'), name: z.string().min(1) }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      const c = await categoryRef(ctx, b.id, a.category);
      await ctx.write('rename_category', { p_id: c.id, p_name: a.name });
      return { data: { id: c.id, from: c.name, name: a.name } };
    },
  }),
  cmd({
    name: 'category.move', summary: '카테고리 위·아래로', risk: 'W', cap: 'build.write', human: 'editor', positional: ['build', 'category', 'direction'],
    args: z.object({ build: A.ref('빌드'), category: A.ref('카테고리'), direction: z.enum(['up', 'down']) }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      const c = await categoryRef(ctx, b.id, a.category);
      await ctx.write('move_category', { p_id: c.id, p_direction: a.direction });
      return { data: { id: c.id, direction: a.direction } };
    },
  }),
  cmd({
    name: 'category.reorder', summary: '카테고리 순서 지정(전체 ID 목록)', risk: 'W', cap: 'build.write', human: 'editor', positional: ['build', 'ids'],
    args: z.object({ build: A.ref('빌드'), ids: A.list('카테고리 ID 순서') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      const ids = (a.ids ?? []).map((x) => plainId(x, '카테고리'));
      await ctx.write('reorder_categories', { p_build_id: b.id, p_ids: ids });
      return { data: { build_id: b.id, ids } };
    },
  }),
  cmd({
    name: 'category.delete', summary: '카테고리 삭제(빈 카테고리)', risk: 'D', cap: 'build.close', human: 'editor', positional: ['build', 'category'],
    args: z.object({ build: A.ref('빌드'), category: A.ref('카테고리') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      const c = await categoryRef(ctx, b.id, a.category);
      const impact = await ctx.api.read('get_delete_impact', { p_type: 'category', p_id: c.id });
      ctx.dryPlan({ impact });
      return { data: await ctx.write('delete_category_v2', { p_id: c.id }, { summary: `카테고리 '${c.name}' 삭제. 영향: ${JSON.stringify(impact)}` }) };
    },
  }),

  // ── 빌드 항목 ──
  cmd({
    name: 'item.list', summary: '빌드 항목 목록', risk: 'R', positional: ['build'],
    args: z.object({ build: A.ref('빌드'), status: A.list('todo,in_progress,done,dropped,carried_over'), discipline: DISC.optional(), outdated: A.bool('새 확정본이 있는 항목만'), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      return paged(ctx, 'v_build_items', { select: ITEM_COLS, filters: {
        build_id: `eq.${b.id}`, status: a.status?.length ? `in.(${a.status.join(',')})` : undefined, discipline: a.discipline && `eq.${a.discipline}`, is_outdated: a.outdated ? 'is.true' : undefined,
      }, limit: a.limit, cursor: a.cursor, all: a.all });
    },
  }),
  cmd({
    name: 'item.get', summary: '빌드 항목 상세', risk: 'R', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45') }),
    async run(ctx, a) { return { data: await itemRow(ctx, a.target) }; },
  }),
  cmd({
    name: 'item.unassigned', summary: '빌드에서 빠진 항목(백로그)', risk: 'R',
    args: z.object({ limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) { return paged(ctx, 'v_unassigned_items', { select: 'id,title,discipline,kind,status,document_id,document_title,unassigned_reason,updated_at', limit: a.limit, cursor: a.cursor, all: a.all }); },
  }),
  cmd({
    name: 'item.history', summary: '항목에 연결됐던 기획서 이력', risk: 'R', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45') }),
    async run(ctx, a) { return { data: await ctx.api.read('item_doc_history', { p_item_id: itemId(a.target) }) }; },
  }),
  cmd({
    name: 'item.create', summary: '빌드 항목 만들기', risk: 'W', cap: 'build.write', human: 'editor', positional: ['build', 'title'],
    args: z.object({ build: A.ref('빌드'), title: z.string().min(1), category: A.optRef('카테고리 이름 또는 ID(생략하면 첫 카테고리)'), discipline: DISC.default('common'), kind: z.enum(['feature', 'resource']).default('feature'), scope_note: z.string().optional(), doc: A.optRef('연결할 기획서 DOC-12') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      let catId: number;
      if (a.category) catId = (await categoryRef(ctx, b.id, a.category)).id;
      else {
        const cats = await ctx.api.select<{ id: number }>('categories', { select: 'id', build_id: `eq.${b.id}`, order: 'sort_order.asc,id.asc', limit: '1' });
        if (!cats.length) throw usage('이 빌드에 카테고리가 없습니다. pt category create로 먼저 만드세요.');
        catId = cats[0].id;
      }
      const id = await ctx.write<number>('create_item', { p_build_id: b.id, p_category_id: catId, p_title: a.title, p_discipline: a.discipline, p_kind: a.kind, p_scope_note: a.scope_note ?? '', p_document_id: a.doc ? docId(a.doc) : null });
      return { data: { id, key: `ITEM-${id}`, build_id: b.id, category_id: catId } };
    },
  }),
  cmd({
    name: 'item.update', summary: '빌드 항목 수정(제목·직군·종류·범위·상태)', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45'), title: z.string().min(1).optional(), discipline: DISC.optional(), kind: z.enum(['feature', 'resource']).optional(), scope_note: z.string().optional(), status: ITEM_STATUS.optional(), reason: A.reason }),
    async run(ctx, a) {
      const i = await itemRow(ctx, a.target);
      const args = { p_id: i.id, p_title: a.title ?? i.title, p_discipline: a.discipline ?? i.discipline, p_kind: a.kind ?? i.kind, p_scope_note: a.scope_note ?? i.scope_note, p_status: a.status ?? i.status, p_reason: a.reason ?? null };
      await ctx.write('update_item', args, { target: `ITEM-${i.id}` });
      return { data: { id: i.id, title: args.p_title, discipline: args.p_discipline, kind: args.p_kind, status: args.p_status } };
    },
  }),
  cmd({
    name: 'item.move', summary: '항목 위·아래 또는 다른 카테고리로', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45'), direction: z.enum(['up', 'down']).optional(), category: A.optRef('옮길 카테고리') }),
    async run(ctx, a) {
      const i = await itemRow(ctx, a.target);
      if (!a.direction && !a.category) throw usage('--direction 또는 --category를 주세요.');
      const cat = a.category ? (await categoryRef(ctx, i.build_id!, a.category)).id : null;
      await ctx.write('move_item', { p_id: i.id, p_direction: a.direction ?? null, p_category_id: cat });
      return { data: { id: i.id, direction: a.direction ?? null, category_id: cat } };
    },
  }),
  cmd({
    name: 'item.reorder', summary: '카테고리 안 항목 순서(전체 ID 목록)', risk: 'W', cap: 'build.write', human: 'editor', positional: ['build', 'category', 'ids'],
    args: z.object({ build: A.ref('빌드'), category: A.ref('카테고리'), ids: A.list('항목 ID 순서') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      const c = await categoryRef(ctx, b.id, a.category);
      const ids = (a.ids ?? []).map(itemId);
      await ctx.write('reorder_items', { p_build_id: b.id, p_category_id: c.id, p_ids: ids });
      return { data: { category_id: c.id, ids } };
    },
  }),
  cmd({
    name: 'item.link', summary: '외부 링크(Jira 등) 지정·해제', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45'), url: z.string().optional().describe('비우려면 생략'), key: z.string().optional() }),
    async run(ctx, a) {
      const id = itemId(a.target);
      await ctx.write('set_item_external_link', { p_item_id: id, p_url: a.url ?? null, p_key: a.key ?? null });
      return { data: { id, url: a.url ?? null, key: a.key ?? null } };
    },
  }),
  cmd({
    name: 'item.pin', summary: '항목에 기획서 확정 리비전 고정', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['target', 'doc'],
    args: z.object({ target: A.ref('ITEM-45'), doc: A.ref('DOC-12'), rev: z.union([z.string(), z.number()]).optional().describe('확정 리비전(vN 또는 rev_no). 생략하면 최신 확정본') }),
    async run(ctx, a) {
      const id = itemId(a.target);
      const d = await docRow(ctx, a.doc);
      const rev = a.rev !== undefined ? (await revRow(ctx, d, a.rev)).id : null;
      await ctx.write('assign_document', { p_item_id: id, p_document_id: d.id, p_revision_id: rev });
      return { data: { item_id: id, document_id: d.id, revision_id: rev } };
    },
  }),
  cmd({
    name: 'item.unpin', summary: '항목의 기획서 연결 해제', risk: 'D', cap: 'doc.write', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45'), reason: A.reasonReq }),
    async run(ctx, a) {
      const id = itemId(a.target);
      await ctx.write('unassign_document', { p_item_id: id, p_reason: a.reason }, { summary: `ITEM-${id}의 기획서 연결을 해제합니다.` });
      return { data: { item_id: id, unpinned: true } };
    },
  }),
  cmd({
    name: 'item.repin', summary: '항목 고정 리비전 바꾸기(--expect로 낙관적 잠금)', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45'), rev: z.union([z.string(), z.number()]).default('published').describe('vN, rev_no 또는 published'), expect: z.union([z.string(), z.number()]).optional().describe('현재 고정 리비전 ID(생략하면 지금 값)'), reason: A.reasonReq }),
    async run(ctx, a) {
      const i = await itemRow(ctx, a.target);
      if (!i.document_id) throw usage('기획서가 연결되지 않은 항목입니다. pt item pin을 쓰세요.');
      const d = await docRow(ctx, String(i.document_id));
      const rev = await revRow(ctx, d, a.rev);
      const expected = a.expect !== undefined ? Number(a.expect) : i.pinned_revision_id;
      await ctx.write('repin_item', { p_item_id: i.id, p_revision_id: rev.id, p_expected_revision_id: expected, p_reason: a.reason }, { target: `ITEM-${i.id}` });
      return { data: { item_id: i.id, from_revision_id: expected, revision_id: rev.id, version_no: rev.version_no } };
    },
  }),
  cmd({
    name: 'item.assign-build', summary: '백로그 항목을 빌드에 넣기', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target', 'build'],
    args: z.object({ target: A.ref('ITEM-45'), build: A.ref('빌드'), category: A.ref('카테고리'), reason: A.reasonReq }),
    async run(ctx, a) {
      const id = itemId(a.target);
      const b = await buildRef(ctx, a.build);
      const c = await categoryRef(ctx, b.id, a.category);
      await ctx.write('assign_item_to_build', { p_item_id: id, p_build_id: b.id, p_category_id: c.id, p_reason: a.reason });
      return { data: { item_id: id, build_id: b.id, category_id: c.id } };
    },
  }),
  cmd({
    name: 'item.unassign-build', summary: '항목을 빌드에서 빼기(백로그로)', risk: 'D', cap: 'build.write', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45'), reason: A.reasonReq }),
    async run(ctx, a) {
      const id = itemId(a.target);
      await ctx.write('unassign_item_from_build', { p_item_id: id, p_reason: a.reason }, { summary: `ITEM-${id}을(를) 빌드에서 뺍니다.` });
      return { data: { item_id: id, unassigned: true } };
    },
  }),
  cmd({
    name: 'item.delete', summary: '빌드 항목 삭제', risk: 'D', cap: 'build.close', human: 'editor', positional: ['target'],
    args: z.object({ target: A.ref('ITEM-45'), reason: A.reasonReq }),
    async run(ctx, a) {
      const id = itemId(a.target);
      const impact = await ctx.api.read('get_delete_impact', { p_type: 'item', p_id: id });
      ctx.dryPlan({ impact });
      return { data: await ctx.write('delete_item_v2', { p_id: id, p_reason: a.reason }, { summary: `ITEM-${id} 삭제. 영향: ${JSON.stringify(impact)}` }) };
    },
  }),
];
