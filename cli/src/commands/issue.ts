// 8.11 이슈
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { EMPTY_REPRO, reproFilled, withRepro, type ReproForm } from '../../../app/src/lib/reproForm';
import type { Ctx } from '../core/context';
import { PtError, nextStep, usage } from '../core/errors';
import { decodeCursor, encodeCursor } from '../core/ids';
import { buildRef, docId, docRow, issueId, itemId, revRow, userIdOf } from '../core/resolve';
import { A, cmd, parseSets } from '../registry/types';
import { uploadAttachment } from './attach';

const TYPE = z.enum(['task', 'bug', 'request']);
const STATUS = z.enum(['todo', 'in_progress', 'review', 'done', 'canceled']);
const PRIO = z.enum(['p0', 'p1', 'p2', 'p3']);
const DISC = z.enum(['dev', 'art3d', 'common']);
const LIST_COLS = ['id', 'title', 'type', 'status', 'priority', 'assignee_id', 'assignee_name', 'reporter_name', 'discipline', 'build_id', 'build_name', 'item_id', 'due_date', 'labels', 'version', 'updated_at', 'spec_link_count', 'open_blocker_count', 'is_watching'];

interface IssueRow { id: number; version: number; title: string; status: string; build_id: number | null; [k: string]: unknown }

async function issueRow(ctx: Ctx, ref: string): Promise<IssueRow> {
  const id = issueId(ref);
  const r = await ctx.api.one<IssueRow>('v_issues', { select: '*', id: `eq.${id}` }, `이슈 ISSUE-${id}`);
  if (r.deleted_at) throw new PtError('NOT_FOUND', `ISSUE-${id}은(는) 삭제된 이슈입니다.`);
  return r;
}

// --expect-version을 생략하면 직전 조회 버전을 쓰고 경고한다 (6.5)
async function version(ctx: Ctx, ref: string, expect?: number): Promise<{ row: IssueRow; version: number }> {
  const row = await issueRow(ctx, ref);
  if (expect === undefined) ctx.warn(`--expect-version을 주지 않아 방금 읽은 버전 ${row.version}을 씁니다. 동시 수정을 막으려면 issue get에서 받은 version을 넘기세요.`);
  else if (expect !== row.version) {
    throw new PtError('CONFLICT', `이슈가 바뀌었습니다(기대 ${expect}, 현재 ${row.version}).`, { reason: 'version_mismatch', details: { current_version: row.version },
      next: [nextStep('issue.get', { target: `ISSUE-${row.id}` }, ['target'])] });
  }
  return { row, version: expect ?? row.version };
}

function onConflict(e: unknown, id: number): never {
  if (e instanceof PtError && e.code === 'CONFLICT' && !e.next?.length) e.next = [nextStep('issue.get', { target: `ISSUE-${id}` }, ['target'])];
  throw e;
}

const patchFields = {
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(16384).optional(),
  description_file: z.string().optional().describe('설명 파일(-는 표준 입력)'),
  type: TYPE.optional(),
  priority: PRIO.optional(),
  discipline: z.union([DISC, z.literal('none')]).optional(),
  assignee: z.string().optional().describe('사용자(me, 이름, UUID). 비우려면 none'),
  due: A.optDate('마감일'),
  labels: A.list('라벨(쉼표)'),
  external_url: z.string().optional(),
  external_key: z.string().optional(),
};

async function buildPatch(ctx: Ctx, a: Record<string, unknown>): Promise<Record<string, unknown>> {
  const p: Record<string, unknown> = {};
  const sets = parseSetsSafe(a.set as string[] | undefined);
  const merged = { ...sets, ...Object.fromEntries(Object.entries(a).filter(([k, v]) => v !== undefined && k in patchFields)) } as Record<string, unknown>;
  if (merged.description_file) merged.description = readFileSync(merged.description_file === '-' ? 0 : String(merged.description_file), 'utf8');
  for (const k of ['title', 'description', 'type', 'priority', 'external_url', 'external_key']) if (merged[k] !== undefined) p[k] = merged[k] === 'none' && k.startsWith('external') ? null : merged[k];
  if (merged.discipline !== undefined) p.discipline = merged.discipline === 'none' ? null : merged.discipline;
  if (merged.due !== undefined || merged.due_date !== undefined) { const d = (merged.due ?? merged.due_date) as string; p.due_date = d === 'none' ? null : d; }
  if (merged.labels !== undefined) p.labels = Array.isArray(merged.labels) ? merged.labels : String(merged.labels).split(',').map((s) => s.trim()).filter(Boolean);
  if (merged.assignee !== undefined || merged.assignee_id !== undefined) {
    const v = String(merged.assignee ?? merged.assignee_id);
    p.assignee_id = v === 'none' ? null : await userIdOf(ctx, v);
  }
  return p;
}

// 앱의 언리얼 재현 양식과 같은 글을 설명 끝에 붙인다(모두 선택)
const reproFields = {
  repro_map: z.string().max(200).optional().describe('재현 양식: 맵'),
  repro_run: z.enum(['pie', 'standalone', 'package']).optional().describe('재현 양식: 실행 방식'),
  repro_net: z.enum(['single', 'host', 'client', 'server']).optional().describe('재현 양식: 네트워크'),
  repro_version: z.string().max(200).optional().describe('재현 양식: 실행 파일 버전'),
  repro_steps: z.string().optional().describe('재현 양식: 재현 순서(줄마다 한 단계, 번호는 자동)'),
  repro_expected: z.string().optional().describe('재현 양식: 기대 결과'),
  repro_actual: z.string().optional().describe('재현 양식: 실제 결과'),
};
function reproOf(a: Record<string, unknown>): ReproForm {
  const f: Record<string, unknown> = { ...EMPTY_REPRO };
  for (const k of Object.keys(EMPTY_REPRO)) if (a[`repro_${k}`] !== undefined) f[k] = a[`repro_${k}`];
  return f as unknown as ReproForm;
}

function parseSetsSafe(sets: string[] | undefined) {
  try { return parseSets(sets); } catch (e) { throw usage((e as Error).message); }
}

export const issueCommands = [
  cmd({
    name: 'issue.list', summary: '이슈 목록(정렬 키 순)', risk: 'R',
    args: z.object({
      build: z.string().optional().describe('빌드 이름·ID 또는 backlog'), status: A.list('todo,in_progress,review,done,canceled'), assignee: z.string().optional().describe('me, unassigned, 이름, UUID'),
      reporter: z.string().optional(), priority: PRIO.optional(), type: TYPE.optional(), discipline: DISC.optional(), item: A.optRef('ITEM-45'), label: z.string().optional(), q: z.string().optional(),
      recent_closed_only: A.bool('완료·취소는 최근 14일만'), limit: A.limit, cursor: A.cursor, all: A.all,
    }),
    async run(ctx, a) {
      const f: Record<string, unknown> = {};
      if (a.build) f.build_id = a.build === 'backlog' ? 'backlog' : String((await buildRef(ctx, a.build)).id);
      if (a.status?.length) f.status = a.status.length === 1 ? a.status[0] : a.status;
      if (a.assignee) f.assignee_id = a.assignee === 'unassigned' || a.assignee === 'me' ? a.assignee : await userIdOf(ctx, a.assignee);
      if (a.reporter) f.reporter_id = await userIdOf(ctx, a.reporter);
      for (const k of ['priority', 'type', 'discipline', 'label', 'q'] as const) if (a[k]) f[k] = a[k];
      if (a.item) f.item_id = itemId(a.item);
      if (a.recent_closed_only) f.recent_closed_only = true;
      let after = a.cursor ? decodeCursor(a.cursor, ctx.cmd.name, f, ctx.api.server) as { sort_key: string; id: number } : null;
      const rows: Record<string, unknown>[] = [];
      const max = a.all ? 2000 : a.limit;
      let next: string | null = null;
      for (;;) {
        const want = Math.min(a.all ? 200 : a.limit, max - rows.length);
        const batch = await ctx.api.read<Array<Record<string, unknown>>>('list_issues', { p_filter: f, p_cursor: after, p_limit: want + 1 });
        const more = batch.length > want;
        for (const r of batch.slice(0, want)) rows.push(Object.fromEntries(LIST_COLS.concat('sort_key').map((k) => [k, r[k]])));
        const last = rows[rows.length - 1];
        after = last ? { sort_key: String(last.sort_key), id: Number(last.id) } : after;
        next = more && after ? encodeCursor(ctx.cmd.name, f, ctx.api.server, after) : null;
        if (!a.all || !more || rows.length >= max) break;
      }
      return { data: rows, page: { next_cursor: next, limit: a.limit } };
    },
  }),
  cmd({
    name: 'issue.get', summary: '이슈 상세(감시·연결 기획서·선후행 포함)', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ target: A.ref('ISSUE-311') }),
    async run(ctx, a) {
      const row = await issueRow(ctx, a.target);
      const [specs, deps, attachments] = await Promise.all([
        ctx.api.select('v_issue_spec_links', { select: 'document_id,document_title,document_kind,revision_id,linked_version_no,latest_version_no,is_outdated', issue_id: `eq.${row.id}` }),
        ctx.api.select('v_issue_dependencies', { select: '*', or: `(blocker_id.eq.${row.id},blocked_id.eq.${row.id})` }),
        ctx.api.select('attachments', { select: 'id,original_name,mime,size_bytes,created_at', issue_id: `eq.${row.id}`, purging_at: 'is.null' }),
      ]);
      return { data: { ...row, spec_links: specs, dependencies: deps, attachments } };
    },
  }),
  cmd({
    name: 'issue.stats', summary: '이슈 통계(빌드별)', risk: 'R',
    args: z.object({ build: A.optRef('빌드') }),
    async run(ctx, a) { return { data: await ctx.api.read('get_issue_stats', { p_build_id: a.build ? (await buildRef(ctx, a.build)).id : null }) }; },
  }),
  cmd({
    name: 'issue.create', summary: '이슈 만들기(--attach로 스크린샷·HTML 첨부)', risk: 'W', cap: 'issue.write', human: 'viewer', positional: ['title'],
    examples: ['pt issue create "로그인 버튼이 안 눌림" --type bug --priority p1 --build 0.0.4 --attach shot.png',
      'pt issue create "문이 안 열림" --type bug --repro-map L_Arena_01 --repro-run package --repro-net client --repro-version 0.4.2-1834 --repro-actual "호스트에서만 열린다"'],
    args: z.object({ ...patchFields, ...reproFields, title: z.string().trim().min(1).max(200), build: A.optRef('빌드'), item: A.optRef('ITEM-45'), attach: A.list('첨부 파일(여러 개)'), set: A.sets }),
    async run(ctx, a) {
      const p = await buildPatch(ctx, a);
      p.title = a.title;
      const repro = reproOf(a);
      if (reproFilled(repro)) p.description = withRepro(String(p.description ?? ''), repro);
      if (a.build) p.build_id = (await buildRef(ctx, a.build)).id;
      if (a.item) p.item_id = itemId(a.item);
      const id = await ctx.write<number>('create_issue', { p });
      const files = a.attach ?? [];
      if (files.length) {
        const refs: string[] = [];
        for (const f of files.slice(0, 5)) refs.push((await uploadAttachment(ctx, 'issues', id, f)).markdown);
        const cur = await issueRow(ctx, String(id));
        const description = `${cur.description ?? ''}${cur.description ? '\n\n' : ''}${refs.join('\n')}`;
        await ctx.write('update_issue', { p_id: id, p_expected_version: cur.version, p_patch: { description }, p_reason: null });
      }
      return { data: { id, key: `ISSUE-${id}`, attachments: files.length } };
    },
  }),
  cmd({
    name: 'issue.update', summary: '이슈 수정(--set key=value 또는 개별 옵션, --expect-version 권장)', risk: 'W', cap: 'issue.write', human: '관계별', positional: ['target'],
    args: z.object({ target: A.ref('ISSUE-311'), ...patchFields, set: A.sets, expect_version: z.coerce.number().int().positive().optional(), reason: A.reason }),
    async run(ctx, a) {
      const p = await buildPatch(ctx, a);
      if (!Object.keys(p).length) throw usage('바꿀 필드를 주세요(--set key=value 또는 --title 등). 상태는 issue move, 빌드는 issue set-build를 쓰세요.');
      const { row, version: v } = await version(ctx, a.target, a.expect_version);
      try {
        return { data: await ctx.write('update_issue', { p_id: row.id, p_expected_version: v, p_patch: p, p_reason: a.reason ?? null }, { target: `ISSUE-${row.id}` }) };
      } catch (e) { onConflict(e, row.id); }
    },
  }),
  cmd({
    name: 'issue.move', summary: '이슈 상태·순서 바꾸기', risk: 'W', cap: 'issue.write', human: '관계별', positional: ['target', 'status'],
    args: z.object({ target: A.ref('ISSUE-311'), status: STATUS, after: A.optRef('이 이슈 뒤로'), before: A.optRef('이 이슈 앞으로'), expect_version: z.coerce.number().int().positive().optional() }),
    async run(ctx, a) {
      const { row, version: v } = await version(ctx, a.target, a.expect_version);
      try {
        return { data: await ctx.write('move_issue', { p_id: row.id, p_expected_version: v, p_status: a.status, p_after_id: a.after ? issueId(a.after) : null, p_before_id: a.before ? issueId(a.before) : null }, { target: `ISSUE-${row.id}` }) };
      } catch (e) { onConflict(e, row.id); }
    },
  }),
  cmd({
    name: 'issue.set-build', summary: '이슈의 빌드(백로그는 backlog)·항목 지정', risk: 'W', cap: 'issue.write', human: 'editor', positional: ['target', 'build'],
    args: z.object({ target: A.ref('ISSUE-311'), build: z.string().describe('빌드 또는 backlog'), item: A.optRef('ITEM-45'), expect_version: z.coerce.number().int().positive().optional(), reason: A.reason }),
    async run(ctx, a) {
      const { row, version: v } = await version(ctx, a.target, a.expect_version);
      const b = a.build === 'backlog' ? null : (await buildRef(ctx, a.build)).id;
      try {
        return { data: await ctx.write('set_issue_build', { p_id: row.id, p_expected_version: v, p_build_id: b, p_item_id: a.item ? itemId(a.item) : null, p_reason: a.reason ?? null }, { target: `ISSUE-${row.id}` }) };
      } catch (e) { onConflict(e, row.id); }
    },
  }),
  cmd({
    name: 'issue.watch', summary: '이슈 감시', risk: 'W', cap: 'issue.write', human: '사람 멤버', positional: ['target'],
    args: z.object({ target: A.ref('ISSUE-311') }),
    async run(ctx, a) { const id = issueId(a.target); await ctx.write('watch_issue', { p_issue_id: id, p_watch: true }); return { data: { id, watching: true } }; },
  }),
  cmd({
    name: 'issue.unwatch', summary: '이슈 감시 해제', risk: 'W', cap: 'issue.write', human: '사람 멤버', positional: ['target'],
    args: z.object({ target: A.ref('ISSUE-311') }),
    async run(ctx, a) { const id = issueId(a.target); await ctx.write('watch_issue', { p_issue_id: id, p_watch: false }); return { data: { id, watching: false } }; },
  }),
  cmd({
    name: 'issue.dep.list', summary: '선후행 관계', risk: 'R', positional: ['target'],
    args: z.object({ target: A.ref('ISSUE-311') }),
    async run(ctx, a) { const id = issueId(a.target); return { data: await ctx.api.select('v_issue_dependencies', { select: '*', or: `(blocker_id.eq.${id},blocked_id.eq.${id})` }) }; },
  }),
  cmd({
    name: 'issue.dep.add', summary: '선행 이슈 추가(blocker가 끝나야 blocked 진행)', risk: 'W', cap: 'issue.write', human: '관계별', positional: ['blocker', 'blocked'],
    args: z.object({ blocker: A.ref('먼저 끝나야 하는 이슈'), blocked: A.ref('막힌 이슈') }),
    async run(ctx, a) {
      const x = issueId(a.blocker), y = issueId(a.blocked);
      await ctx.write('add_issue_dependency', { p_blocker_id: x, p_blocked_id: y });
      return { data: { blocker_id: x, blocked_id: y } };
    },
  }),
  cmd({
    name: 'issue.dep.rm', summary: '선행 관계 삭제', risk: 'W', cap: 'issue.write', human: '관계별', positional: ['blocker', 'blocked'],
    args: z.object({ blocker: A.ref('선행 이슈'), blocked: A.ref('막힌 이슈') }),
    async run(ctx, a) {
      const x = issueId(a.blocker), y = issueId(a.blocked);
      await ctx.write('remove_issue_dependency', { p_blocker_id: x, p_blocked_id: y });
      return { data: { blocker_id: x, blocked_id: y, removed: true } };
    },
  }),
  cmd({
    name: 'issue.spec.list', summary: '연결된 기획서', risk: 'R', positional: ['target'],
    args: z.object({ target: A.ref('ISSUE-311') }),
    async run(ctx, a) { return { data: await ctx.api.select('v_issue_spec_links', { select: '*', issue_id: `eq.${issueId(a.target)}` }) }; },
  }),
  ...(['link', 'unlink', 'repin'] as const).map((op) => cmd({
    name: `issue.spec.${op}`, summary: op === 'link' ? '기획서 연결(최신 확정본 고정)' : op === 'unlink' ? '기획서 연결 해제' : '연결 기획서를 최신 확정본으로', risk: 'W', cap: 'issue.write', human: 'editor', positional: ['target', 'doc'],
    args: z.object({ target: A.ref('ISSUE-311'), doc: A.ref('DOC-12'), expect_version: z.coerce.number().int().positive().optional() }),
    async run(ctx, a) {
      const { row, version: v } = await version(ctx, a.target, a.expect_version);
      try {
        return { data: await ctx.write(`${op}_issue_spec`, { p_issue_id: row.id, p_expected_version: v, p_document_id: docId(a.doc) }, { target: `ISSUE-${row.id}` }) };
      } catch (e) { onConflict(e, row.id); }
    },
  })),
  cmd({
    name: 'issue.from-revision', summary: '리비전에서 이슈 여러 개 만들기(JSON 배열)', risk: 'W', cap: 'issue.write', human: 'editor', positional: ['doc'],
    args: z.object({ doc: A.ref('DOC-12'), rev: z.union([z.string(), z.number()]).default('published'), issues: z.union([z.string(), z.array(z.any())]).describe('[{title, type, priority, assignee_id, discipline, due_date, description}] 또는 그 파일'), build: A.optRef('빌드'), item: A.optRef('ITEM') }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.doc);
      const rev = await revRow(ctx, d, a.rev);
      let issues: unknown = a.issues;
      if (typeof issues === 'string') { try { issues = JSON.parse(readFileSync(issues === '-' ? 0 : issues, 'utf8')); } catch { throw usage('--issues는 JSON 배열(또는 그 파일)이어야 합니다.'); } }
      if (!Array.isArray(issues) || !issues.length) throw usage('만들 이슈가 없습니다.');
      return { data: await ctx.write('create_issues_from_revision', { p: { revision_id: rev.id, issues, build_id: a.build ? (await buildRef(ctx, a.build)).id : null, item_id: a.item ? itemId(a.item) : null } }) };
    },
  }),
  cmd({
    name: 'issue.attach', summary: '이슈에 이미지·HTML 첨부(설명 끝에 참조 추가)', risk: 'W', cap: 'attachment', human: 'viewer', positional: ['target', 'files'],
    args: z.object({ target: A.ref('ISSUE-311'), files: A.list('파일'), no_append: A.bool('설명에 참조를 붙이지 않음') }),
    async run(ctx, a) {
      const row = await issueRow(ctx, a.target);
      const files = a.files ?? [];
      if (!files.length) throw usage('첨부할 파일을 주세요.');
      const out = [];
      for (const f of files.slice(0, 5)) out.push(await uploadAttachment(ctx, 'issues', row.id, f));
      if (!a.no_append) {
        const cur = await issueRow(ctx, String(row.id));
        const description = `${cur.description ?? ''}${cur.description ? '\n\n' : ''}${out.map((o) => o.markdown).join('\n')}`;
        await ctx.write('update_issue', { p_id: row.id, p_expected_version: cur.version, p_patch: { description }, p_reason: null });
      }
      return { data: { issue_id: row.id, attachments: out.map(({ id, name, bytes, markdown }) => ({ id, name, bytes, markdown })) } };
    },
  }),
  cmd({
    name: 'issue.delete', summary: '이슈 삭제', risk: 'D', cap: 'issue.delete', human: '관계별', positional: ['target'],
    args: z.object({ target: A.ref('ISSUE-311'), reason: A.reasonReq }),
    async run(ctx, a) {
      const row = await issueRow(ctx, a.target);
      await ctx.write('delete_issue_v2', { p_id: row.id, p_reason: a.reason }, { summary: `ISSUE-${row.id} '${row.title}' 삭제`, target: `ISSUE-${row.id}` });
      return { data: { deleted: row.id } };
    },
  }),
];
