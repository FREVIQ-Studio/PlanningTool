// 빌드별 플레이테스트 회차(20261214100101). 회차는 ID나 '빌드/회차'(예: 0.4.2/2)로 가리킨다.
import { z } from 'zod';
import type { Ctx } from '../core/context';
import { PtError, usage } from '../core/errors';
import { buildRef, issueId, itemId, plainId } from '../core/resolve';
import { A, cmd } from '../registry/types';
import { uploadAttachment } from './attach';

interface Round { id: number; build_id: number; round: number; status: 'open' | 'closed'; items_total: number }
interface Item { id: number; title: string; result: string; note: string; issue_id: number | null }
const PT = A.ref("회차 ID 또는 '빌드/회차'(예: 0.4.2/2)");
const texts = (what: string) => z.union([z.array(z.string()), z.string()]).transform((v) => (Array.isArray(v) ? v : [v]).map((s) => s.trim()).filter(Boolean)).optional().describe(what);
const ids = (what: string) => A.list(`${what} 시험 항목 ID(playtest get의 items[].id), 쉼표로 여럿`);

async function roundRow(ctx: Ctx, ref: string): Promise<Round> {
  const m = /^(.+)\/(\d+)$/.exec(ref);
  if (!m) return ctx.api.one<Round>('v_playtests', { select: '*', id: `eq.${plainId(ref, '회차')}` }, `플레이테스트 회차 ${ref}`);
  const b = await buildRef(ctx, m[1]);
  return ctx.api.one<Round>('v_playtests', { select: '*', build_id: `eq.${b.id}`, round: `eq.${m[2]}` }, `Build ${b.name}의 ${m[2]}회차`);
}
const itemsOf = (ctx: Ctx, id: number) => ctx.api.select<Item>('v_playtest_items', { select: '*', playtest_id: `eq.${id}`, order: 'sort_order.asc,id.asc', limit: '500' });
const newItems = (a: { items?: string[]; title?: string[] }) => [...(a.items ?? []).map((i) => ({ item_id: itemId(i) })), ...(a.title ?? []).map((title) => ({ title }))];

export const playtestCommands = [
  cmd({
    name: 'playtest.list', summary: '빌드의 플레이테스트 회차와 통과·실패·미확인 수', risk: 'R', positional: ['build'],
    args: z.object({ build: A.ref('빌드') }),
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      return { data: await ctx.api.select('v_playtests', { select: '*', build_id: `eq.${b.id}`, order: 'round.desc', limit: '200' }) };
    },
  }),
  cmd({
    name: 'playtest.get', summary: '회차의 항목별 결과와 피드백', risk: 'R', positional: ['target'], untrusted: true,
    args: z.object({ target: PT }),
    async run(ctx, a) {
      const playtest = await roundRow(ctx, a.target);
      const [items, feedback] = await Promise.all([itemsOf(ctx, playtest.id),
        ctx.api.select('v_playtest_feedback', { select: '*', playtest_id: `eq.${playtest.id}`, order: 'id.asc', limit: '2000' })]);
      return { data: { playtest, items, feedback }, untrusted: true };
    },
  }),
  cmd({
    name: 'playtest.start', summary: '회차 시작(--retry: 마지막 회차의 실패·미확인만)', risk: 'W', cap: 'build.write', human: 'editor', positional: ['build'],
    args: z.object({
      build: A.ref('빌드'), retry: A.bool('마지막 회차의 실패·미확인만 가져온다'), from: A.optInt('가져올 회차 번호(--retry 대신)'),
      all_items: A.bool('제외·이관되지 않은 빌드 항목을 모두 넣는다'), items: A.list('넣을 빌드 항목 ITEM-1,ITEM-2'), title: texts('직접 적는 항목(여러 번)'),
      exe_version: z.string().max(80).optional().describe('실행 파일 버전'), note: z.string().max(2000).optional(), close_open: A.bool('진행 중인 회차를 종료하고 시작'),
    }),
    examples: ['pt playtest start 0.4.2 --all-items --exe-version 0.4.2-1834', 'pt playtest start 0.4.2 --retry --close-open'],
    async run(ctx, a) {
      const b = await buildRef(ctx, a.build);
      let from: number | null = null;
      if (a.retry || a.from !== undefined) {
        const [r] = await ctx.api.select<Round>('v_playtests', { select: 'id,round', build_id: `eq.${b.id}`, round: a.from !== undefined ? `eq.${a.from}` : undefined, order: 'round.desc', limit: '1' });
        if (!r) throw new PtError('NOT_FOUND', '이 빌드에 가져올 회차가 없습니다.');
        from = r.id;
      }
      const items: object[] = newItems(a);
      if (a.all_items) {
        const rows = await ctx.api.select<{ id: number }>('v_build_items', { select: 'id', build_id: `eq.${b.id}`, status: 'not.in.(dropped,carried_over)', order: 'category_sort_order.asc,sort_order.asc,id.asc', limit: '500' });
        items.unshift(...rows.map((r) => ({ item_id: r.id })));
      }
      if (!from && !items.length) throw usage('--retry, --all-items, --items, --title 가운데 하나로 시험할 항목을 주세요.');
      const id = await ctx.write<number>('create_playtest', { p: { build_id: b.id, from_playtest_id: from, items, exe_version: a.exe_version ?? '', note: a.note ?? '', close_open: !!a.close_open } });
      return { data: await roundRow(ctx, String(id)) };
    },
  }),
  cmd({
    name: 'playtest.update', summary: '회차의 실행 파일 버전·메모 수정, 종료, 다시 열기', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target'],
    args: z.object({ target: PT, exe_version: z.string().max(80).optional(), note: z.string().max(2000).optional(), status: z.enum(['open', 'closed']).optional().describe('closed=종료, open=다시 열기') }),
    async run(ctx, a) {
      const r = await roundRow(ctx, a.target);
      const { target: _t, ...patch } = a;
      if (!Object.values(patch).some((v) => v !== undefined)) throw usage('바꿀 값을 주세요.');
      await ctx.write('update_playtest', { p_id: r.id, p_patch: patch });
      return { data: await roundRow(ctx, String(r.id)) };
    },
  }),
  cmd({
    name: 'playtest.delete', summary: '회차 삭제(만든 사람·관리자). 올린 이슈는 남는다', risk: 'D', cap: 'build.close', human: '관계별', positional: ['target'],
    args: z.object({ target: PT, reason: A.reasonReq }),
    async run(ctx, a) {
      const r = await roundRow(ctx, a.target);
      await ctx.write('delete_playtest', { p_id: r.id, p_reason: a.reason }, { summary: `플레이테스트 ${r.round}회차(항목 ${r.items_total}개) 삭제`, target: `PLAYTEST-${r.id}` });
      return { data: { deleted: r.id } };
    },
  }),
  cmd({
    name: 'playtest.items.add', summary: '진행 중인 회차에 항목 넣기', risk: 'W', cap: 'build.write', human: 'editor', positional: ['target'],
    args: z.object({ target: PT, items: A.list('빌드 항목 ITEM-1,ITEM-2'), title: texts('직접 적는 항목(여러 번)') }),
    async run(ctx, a) {
      const r = await roundRow(ctx, a.target);
      const items = newItems(a);
      if (!items.length) throw usage('--items나 --title로 넣을 항목을 주세요.');
      return { data: { added: await ctx.write<number>('add_playtest_items', { p_id: r.id, p_items: items }) } };
    },
  }),
  cmd({
    name: 'playtest.items.remove', summary: '진행 중인 회차에서 항목 빼기(적은 결과도 사라진다)', risk: 'D', cap: 'build.write', human: 'editor', positional: ['id'],
    args: z.object({ id: A.int('시험 항목 ID') }),
    async run(ctx, a) {
      await ctx.write('remove_playtest_item', { p_item_id: a.id }, { summary: `플레이테스트 항목 ${a.id} 빼기`, target: String(a.id) });
      return { data: { removed: a.id } };
    },
  }),
  cmd({
    name: 'playtest.result', summary: '항목별 결과 적기(통과·실패·미확인). 이슈는 바꾸지 않는다', risk: 'W', cap: 'issue.write', human: 'viewer', positional: ['target'],
    args: z.object({ target: PT, pass: ids('통과'), fail: ids('실패'), unchecked: ids('미확인으로 되돌릴'), note: z.string().max(1000).optional().describe('적는 항목 모두의 메모') }),
    examples: ['pt playtest result 0.4.2/2 --pass 11,12 --fail 13 --note "문이 호스트에서만 열림"'],
    async run(ctx, a) {
      const r = await roundRow(ctx, a.target);
      const of = (list: string[] | undefined, result: string) => (list ?? []).map((id) => ({ id: plainId(id, '시험 항목'), result, ...(a.note !== undefined ? { note: a.note } : {}) }));
      const results = [...of(a.pass, 'pass'), ...of(a.fail, 'fail'), ...of(a.unchecked, 'unchecked')];
      if (!results.length) throw usage('--pass, --fail, --unchecked 가운데 하나를 주세요.');
      if (new Set(results.map((x) => x.id)).size < results.length) throw usage('같은 항목에 결과를 둘 이상 줄 수 없습니다.');
      const saved = await ctx.write<number>('set_playtest_results', { p_id: r.id, p_results: results });
      return { data: { saved, playtest: await roundRow(ctx, String(r.id)) } };
    },
  }),
  cmd({
    name: 'playtest.feedback.add', summary: '피드백 한 줄과 스크린샷 남기기', risk: 'W', cap: 'comment', human: 'viewer', positional: ['target'],
    args: z.object({ target: PT, text: z.string().max(1000).optional(), item: A.optInt('시험 항목 ID(없으면 회차 전체)'), attach: A.list('스크린샷 파일(최대 5개, attachment 능력 필요)') }),
    async run(ctx, a) {
      const r = await roundRow(ctx, a.target);
      const files = (a.attach ?? []).slice(0, 5);
      if (!a.text?.trim() && !files.length) throw usage('--text나 --attach를 주세요.');
      const refs = [];
      for (const f of files) refs.push((await uploadAttachment(ctx, 'playtests', r.id, f)).markdown);
      const id = await ctx.write<number>('add_playtest_feedback', { p: { playtest_id: r.id, playtest_item_id: a.item ?? null, body: [a.text?.trim(), ...refs].filter(Boolean).join('\n\n') } });
      return { data: { id, playtest_id: r.id, attached: refs.length } };
    },
  }),
  cmd({
    name: 'playtest.feedback.delete', summary: '피드백 삭제(쓴 사람·관리자)', risk: 'D', cap: 'comment', human: '관계별', positional: ['id'],
    args: z.object({ id: A.int('피드백 ID') }),
    async run(ctx, a) {
      await ctx.write('delete_playtest_feedback', { p_id: a.id }, { summary: `플레이테스트 피드백 ${a.id} 삭제`, target: String(a.id) });
      return { data: { deleted: a.id } };
    },
  }),
  cmd({
    name: 'playtest.promote', summary: '실패 항목이나 피드백을 이슈로 올리기(--issue: 있는 이슈에 잇기)', risk: 'W', cap: 'issue.write', human: 'viewer',
    args: z.object({
      item: A.optInt('실패한 시험 항목 ID'), feedback: A.optInt('피드백 ID'), issue: A.optRef('이을 ISSUE-12'), new_issue: A.bool('이어진 이슈가 있어도 새로 만든다'),
      title: z.string().max(200).optional(), priority: z.enum(['p0', 'p1', 'p2', 'p3']).optional(),
    }),
    async run(ctx, a) {
      if ((a.item === undefined) === (a.feedback === undefined)) throw usage('--item과 --feedback 가운데 하나를 주세요.');
      return { data: await ctx.write('promote_playtest', { p: {
        playtest_item_id: a.item ?? null, feedback_id: a.feedback ?? null, issue_id: a.issue ? issueId(a.issue) : null,
        new_issue: !!a.new_issue, title: a.title ?? null, priority: a.priority ?? null } }) };
    },
  }),
];
