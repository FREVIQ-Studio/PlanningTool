// 8.6 기획서, 8.7 캔버스, 8.8 표·DataTable
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { z } from 'zod';
import { createTwoFilesPatch } from 'diff';
import { parseMarkdownTables, diffTables, rowsToMarkdown } from '../../../app/src/lib/tables';
import { validateDataTable, toDataTableJson, toDataTableCsv, dataTableFileName } from '../../../app/src/lib/dataTable';
import type { Ctx } from '../core/context';
import { PtError, nextStep, usage } from '../core/errors';
import { revCache } from '../core/local';
import { docId, docRow, revRow, userIdOf, type DocRow } from '../core/resolve';
import { paged } from '../registry/paging';
import { A, cmd } from '../registry/types';
import { decodeBook, scenarioMarker } from '../../../app/src/scenario/model';
import { applyPatch, decompose, findHeading, lint, sectionRange, visible, type PatchOp } from '../edit/blocks';
import { compose, eolOf, hasConflictMarkers, split, toLf, withEol, type Front } from '../edit/frontmatter';
import { merge3 } from '../edit/merge';
import { diffScenes, parseScene, summarize, validateScene } from '../edit/canvas';

const DISC = z.enum(['planning', 'dev', 'art3d', 'common']);
const DOC_COLS = 'id,parent_id,sort_order,discipline,title,kind,head_rev_no,latest_version_no,latest_published_rev_no,publish_state,assignee_id,assignee_name,due_date,created_by_name,updated_by_name,updated_at,is_ai_author,deleted_at';
const MAX_HUMAN = 1024 * 1024, MAX_AI_MD = 256 * 1024, MAX_CANVAS = 3 * 1024 * 1024;

// 리비전 본문: 캐시가 있어도 현재 세션으로 열람 권한을 먼저 확인한다 (6.4)
export async function revContent(ctx: Ctx, revId: number): Promise<{ title: string; content: string }> {
  const check = await ctx.api.select<{ id: number }>('doc_revisions', { select: 'id', id: `eq.${revId}` });
  const host = ctx.api.server, uid = ctx.userId ?? 'anon';
  if (!check.length) {
    revCache.drop(host, uid, revId);
    throw new PtError('NOT_FOUND', '리비전을 찾을 수 없거나 볼 권한이 없습니다.');
  }
  const hit = revCache.get(host, uid, revId);
  if (hit) return hit;
  const [r] = await ctx.api.select<{ title: string; content: string }>('doc_revisions', { select: 'title,content', id: `eq.${revId}` });
  revCache.put(host, uid, revId, r);
  return r;
}

async function revByNo(ctx: Ctx, docIdNum: number, revNo: number) {
  const [r] = await ctx.api.select<{ id: number }>('doc_revisions', { select: 'id', document_id: `eq.${docIdNum}`, rev_no: `eq.${revNo}` });
  if (!r) throw new PtError('NOT_FOUND', `DOC-${docIdNum} r${revNo}을(를) 찾을 수 없습니다.`);
  return revContent(ctx, r.id);
}

function readText(path: string): string {
  if (path === '-') return readFileSync(0, 'utf8');
  try { return readFileSync(path, 'utf8'); } catch { throw usage(`파일을 읽을 수 없습니다: ${path}`); }
}

function checkSize(ctx: Ctx, kind: string, content: string, isAi: boolean) {
  const bytes = Buffer.byteLength(content);
  const max = kind === 'canvas' ? MAX_CANVAS : isAi ? MAX_AI_MD : MAX_HUMAN;
  if (bytes > max) throw new PtError('INVALID', `본문이 ${(bytes / 1024).toFixed(0)}KiB입니다. 상한 ${(max / 1024).toFixed(0)}KiB.`, { reason: 'too_large' });
  if (kind === 'markdown' && hasConflictMarkers(content)) throw new PtError('INVALID', '충돌 표식(<<<<<<< ======= >>>>>>>)이 남아 있습니다. 정리한 뒤 다시 하세요.', { reason: 'conflict_markers' });
  if (kind === 'markdown') for (const w of lint(content)) ctx.warn(w);
}

async function requireReason(ctx: Ctx, reason: string | undefined): Promise<string | undefined> {
  if ((await ctx.me()).is_ai && (!reason || reason.trim().length < 2)) throw usage('AI 계정의 저장에는 --reason(2자 이상)이 필요합니다.');
  return reason;
}

async function checkLease(ctx: Ctx, d: DocRow, ignore?: boolean) {
  const rows = await ctx.api.select<{ user_id: string; holder_name: string; is_active: boolean; expires_at: string; client_label: string }>('v_edit_leases', { select: 'user_id,holder_name,is_active,expires_at,client_label', document_id: `eq.${d.id}` });
  const me = await ctx.me();
  const l = rows[0];
  if (l?.is_active && l.user_id !== me.id) {
    if (ignore) { ctx.warn(`${l.holder_name}님이 편집 중이지만 --ignore-lease로 저장합니다. 기준 리비전 검사는 그대로입니다.`); return; }
    throw new PtError('CONFLICT', `${l.holder_name}님이 편집 중입니다(${l.client_label}, ${l.expires_at}까지).`, {
      reason: 'lease_held', details: { holder: l.holder_name, expires_at: l.expires_at },
      next: [nextStep('doc.push', { file: '<파일>', ignore_lease: true }, ['file']), nextStep('doc.lease.take-over', { target: `DOC-${d.id}`, reason: '…' }, ['target'])],
    });
  }
}

/** 시나리오 원고는 글과 구조 정보(뒤쪽 주석)의 위치가 맞물려 있다. 글만 고치면 앱의 집필 화면이 열지 못하므로 저장 전에 막는다 */
function checkScenario(before: string, after: string) {
  if ((after.startsWith(scenarioMarker) || decodeBook(before)) && !decodeBook(after)) {
    throw usage('시나리오 원고는 pt로 글을 고칠 수 없습니다. 회차·장면 구조가 깨집니다. Folio 앱의 집필 화면에서 고치세요.');
  }
}

async function save(ctx: Ctx, d: DocRow, base: number, title: string, content: string, reason?: string, extra: Record<string, unknown> = {}) {
  const p: Record<string, unknown> = { id: d.id, base_rev_no: base, title, content, request_id: ctx.ids.peek(), ...extra };
  if (reason) { p.reason = reason; p.change_note = reason; }
  try {
    return await ctx.write<{ rev_no: number; rev_id: number; unchanged?: boolean; duplicate?: boolean }>('save_document_v2', { p }, { target: `DOC-${d.id}` });
  } catch (e) {
    if (e instanceof PtError && e.reason === 'stale_base') {
      e.next = [nextStep('doc.pull', { target: `DOC-${d.id}`, merge: '<파일>' }, ['target'])];
    }
    throw e;
  }
}

async function writeOut(path: string, text: string) {
  writeFileSync(path, text, 'utf8');
}

async function pullMarkdown(ctx: Ctx, d: DocRow, rev: { id: number; rev_no: number }, out?: string) {
  const c = await revContent(ctx, rev.id);
  const front: Front = { pt_doc: d.id, pt_base_rev: rev.rev_no, pt_kind: 'markdown', pt_title: c.title, pt_server: ctx.api.server, pt_eol: eolOf(c.content) };
  const text = compose(front, toLf(c.content));
  if (out) await writeOut(out, text);
  return { front, text, content: c.content };
}

async function pullCanvas(ctx: Ctx, d: DocRow, rev: { id: number; rev_no: number }, out?: string) {
  const c = await revContent(ctx, rev.id);
  const { scene } = parseScene(c.content);
  const text = JSON.stringify({ pt: { doc: d.id, base_rev: rev.rev_no, server: ctx.api.server, title: c.title }, ...scene }, null, 2) + '\n';
  if (out) await writeOut(out, text);
  return { text, content: c.content, title: c.title };
}

async function canvasPush(ctx: Ctx, file: string, reason?: string) {
  const { scene, pt } = parseScene(readText(file));
  if (!pt?.doc || !pt.base_rev) throw usage('캔버스 파일에 "pt": {doc, base_rev, server}가 없습니다. pt canvas pull로 받으세요.');
  if (pt.server !== ctx.api.server) throw usage(`이 파일은 서버 ${pt.server}에서 받았습니다. 현재 프로필 서버는 ${ctx.api.server}입니다.`);
  const d = await docRow(ctx, String(pt.doc));
  if (d.kind !== 'canvas') throw usage(`DOC-${d.id}은(는) 캔버스가 아닙니다.`);
  const v = validateScene(scene, d.id);
  v.warnings.forEach((w) => ctx.warn(w));
  if (v.bytes > MAX_CANVAS) throw new PtError('INVALID', '캔버스 본문이 3MiB를 넘습니다.');
  reason = await requireReason(ctx, reason);
  const title = typeof pt.title === 'string' && pt.title.trim() ? pt.title : d.title;
  // 서버가 임대 토큰을 요구한다: 획득 → 저장 → 해제
  const lease = await ctx.write<{ acquired?: boolean; token?: string; holder_name?: string }>('acquire_edit_lease', { p_document_id: d.id, p_client_label: 'cli' }, { receipt: false });
  if (!lease?.token) {
    throw new PtError('CONFLICT', `${lease?.holder_name ?? '다른 사용자'}님이 편집 중입니다.`, { reason: 'lease_held', details: { holder: lease?.holder_name ?? null },
      next: [nextStep('doc.lease.take-over', { target: `DOC-${d.id}`, reason: '…' }, ['target'])] });
  }
  try {
    const r = await save(ctx, d, pt.base_rev, title, v.json, reason, { lease_token: lease.token });
    try {
      const updated = JSON.stringify({ pt: { ...pt, base_rev: r.rev_no }, ...JSON.parse(v.json) }, null, 2) + '\n';
      writeFileSync(file, updated, 'utf8');
    } catch {
      throw new PtError('INTERNAL', `저장은 됐지만(r${r.rev_no}) 파일의 pt.base_rev를 갱신하지 못했습니다.`, { outcome: 'applied', details: { rev_no: r.rev_no } });
    }
    return { document_id: d.id, ...r };
  } finally {
    try { await ctx.write('release_edit_lease', { p_document_id: d.id, p_token: lease.token }, { receipt: false }); } catch { /* 만료로 정리된다 */ }
  }
}

const docArg = { target: A.ref('DOC-42') };
const revArg = z.union([z.string(), z.number()]).optional().describe('rev_no, rN, vN, head, published');

export const docCommands = [
  cmd({
    name: 'studio.source', summary: 'AI 스튜디오용 원문 출처와 문단 확인', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ ...docArg, rev: revArg, block: z.string().min(1).optional().describe('doc blocks의 문단 ID') }),
    async run(ctx, a) {
      const doc = await docRow(ctx, a.target);
      const rev = await revRow(ctx, doc, a.rev);
      const { title, content } = await revContent(ctx, rev.id);
      const ref = { docId: String(doc.id), revision: 'r' + rev.rev_no, blockId: a.block };
      if (!a.block) return { data: { ref, title, content } };
      if (doc.kind !== 'markdown') throw usage('마크다운 문서만 문단을 선택할 수 있습니다.');
      const block = visible(decompose(toLf(content))).find(b => b.id === a.block);
      if (!block) throw new PtError('NOT_FOUND', '해당 리비전에서 문단을 찾지 못했습니다.');
      return { data: { ref, title, content: block.raw } };
    },
  }),
  cmd({
    name: 'doc.list', summary: '기획서 목록(--deleted: 삭제된 문서)', risk: 'R',
    args: z.object({ deleted: A.bool('삭제된 문서만'), discipline: DISC.optional(), kind: z.enum(['markdown', 'canvas']).optional(), parent: A.optRef('상위 DOC'), q: z.string().optional().describe('제목 검색'), assignee: A.optRef('담당자'), state: z.enum(['draft', 'published', 'published_with_changes']).optional(), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      const assignee = await userIdOf(ctx, a.assignee);
      return paged(ctx, 'v_documents', { select: DOC_COLS, filters: {
        deleted_at: a.deleted ? 'not.is.null' : 'is.null', discipline: a.discipline && `eq.${a.discipline}`, kind: a.kind && `eq.${a.kind}`,
        parent_id: a.parent ? `eq.${docId(a.parent)}` : undefined, title: a.q ? `ilike.*${a.q.replace(/[*%,()]/g, '')}*` : undefined,
        assignee_id: assignee && `eq.${assignee}`, publish_state: a.state && `eq.${a.state}`,
      }, limit: a.limit, cursor: a.cursor, all: a.all });
    },
  }),
  cmd({
    name: 'doc.tree', summary: '기획서 트리(상위·하위)', risk: 'R',
    args: z.object({ discipline: DISC.optional() }),
    async run(ctx, a) {
      const rows = await ctx.api.select<{ id: number; parent_id: number | null; sort_order: number; title: string; kind: string; publish_state: string; discipline: string }>('v_documents', {
        select: 'id,parent_id,sort_order,title,kind,publish_state,discipline', deleted_at: 'is.null', discipline: a.discipline && `eq.${a.discipline}`, order: 'sort_order.asc,id.asc', limit: '5000',
      });
      type Node = (typeof rows)[number] & { children: Node[] };
      const map = new Map<number, Node>(rows.map((r) => [r.id, { ...r, children: [] }]));
      const roots: Node[] = [];
      for (const n of map.values()) (n.parent_id && map.get(n.parent_id) ? map.get(n.parent_id)!.children : roots).push(n);
      return { data: roots };
    },
  }),
  cmd({
    name: 'doc.get', summary: '기획서 메타와 리비전 본문', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ ...docArg, rev: revArg, meta_only: A.bool('본문 없이'), deleted: A.bool('삭제된 문서도') }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target, { deleted: a.deleted });
      const [doc] = await ctx.api.select('v_documents', { select: '*', id: `eq.${d.id}` });
      const rev = await revRow(ctx, d, a.rev);
      if (a.meta_only) return { data: { document: doc, revision: rev } };
      const c = await revContent(ctx, rev.id);
      return { data: { document: doc, revision: rev, content: d.kind === 'canvas' ? undefined : c.content, canvas_summary: d.kind === 'canvas' ? summarize(c.content) : undefined } };
    },
  }),
  cmd({
    name: 'doc.pull', summary: '기획서를 파일로 받기(머리말 포함). --merge: 내 파일과 3방향 병합', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ ...docArg, rev: revArg, out: z.string().optional().describe('저장할 파일(-o)'), o: z.string().optional(), merge: z.string().optional().describe('병합할 로컬 파일') }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const out = a.out ?? a.o;
      if (a.merge) {
        if (d.kind !== 'markdown') throw usage('캔버스는 병합하지 않습니다. pt canvas diff로 비교하세요.');
        const local = split(readText(a.merge));
        if (!local.front || local.front.pt_doc !== d.id) throw usage('병합할 파일의 머리말이 이 문서가 아닙니다.');
        const base = await revByNo(ctx, d.id, local.front.pt_base_rev);
        const head = await revRow(ctx, d, 'head');
        const server = await revContent(ctx, head.id);
        const m = merge3(toLf(base.content), local.body, toLf(server.content));
        const title = local.front.pt_title !== base.title ? local.front.pt_title : server.title;
        if (local.front.pt_title !== base.title && server.title !== base.title && local.front.pt_title !== server.title) ctx.warn(`제목이 양쪽에서 바뀌었습니다. 내 제목을 남겼습니다(서버: ${server.title}).`);
        const front: Front = { ...local.front, pt_base_rev: head.rev_no, pt_title: title, pt_eol: eolOf(server.content) };
        writeFileSync(out ?? a.merge, compose(front, m.text), 'utf8');
        if (m.conflicts) ctx.warn(`충돌 ${m.conflicts}곳에 표식을 남겼습니다. 정리한 뒤 push하세요.`);
        return { data: { file: out ?? a.merge, document_id: d.id, base_rev: local.front.pt_base_rev, merged_onto: head.rev_no, conflicts: m.conflicts } };
      }
      const rev = await revRow(ctx, d, a.rev);
      if (d.kind === 'canvas') {
        const r = await pullCanvas(ctx, d, rev, out);
        return { data: out ? { file: out, document_id: d.id, rev_no: rev.rev_no, kind: 'canvas' } : JSON.parse(r.text) };
      }
      const r = await pullMarkdown(ctx, d, rev, out);
      return { data: out ? { file: out, document_id: d.id, rev_no: rev.rev_no, title: r.front.pt_title, eol: r.front.pt_eol } : { front: r.front, content: toLf(r.content) } };
    },
  }),
  cmd({
    name: 'doc.push', summary: '로컬 파일을 새 리비전으로 저장(기준 리비전 검사)', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['file'],
    args: z.object({ file: z.string().min(1), reason: A.reason, ignore_lease: A.bool('다른 사람이 편집 중이어도 저장(기준 리비전 검사는 유지)') }),
    async run(ctx, a) {
      const text = readText(a.file);
      if (/^\s*\{/.test(text)) return { data: await canvasPush(ctx, a.file, a.reason) };
      const { front, body } = split(text);
      if (!front) throw usage('머리말(pt_doc, pt_base_rev …)이 없습니다. pt doc pull로 받은 파일을 쓰세요.');
      if (front.pt_server !== ctx.api.server) throw usage(`이 파일은 서버 ${front.pt_server}에서 받았습니다. 현재 프로필 서버는 ${ctx.api.server}입니다.`);
      const d = await docRow(ctx, String(front.pt_doc));
      if (d.kind !== 'markdown') throw usage('캔버스는 pt canvas push를 쓰세요.');
      const me = await ctx.me();
      const content = withEol(body, front.pt_eol);
      checkSize(ctx, 'markdown', content, !!me.is_ai);
      const base = await revByNo(ctx, d.id, front.pt_base_rev);
      if (toLf(base.content) === body && base.title === front.pt_title && d.head_rev_no === front.pt_base_rev) {
        return { data: { document_id: d.id, rev_no: d.head_rev_no, unchanged: true } };
      }
      checkScenario(base.content, content);
      const reason = await requireReason(ctx, a.reason);
      await checkLease(ctx, d, a.ignore_lease);
      const r = await save(ctx, d, front.pt_base_rev, front.pt_title, content, reason);
      try {
        writeFileSync(a.file, compose({ ...front, pt_base_rev: r.rev_no }, body), 'utf8');
      } catch {
        throw new PtError('INTERNAL', `저장은 됐지만(r${r.rev_no}) 파일 머리말을 갱신하지 못했습니다. pt_base_rev를 ${r.rev_no}로 고치세요.`, { outcome: 'applied', details: { rev_no: r.rev_no } });
      }
      return { data: { document_id: d.id, ...r } };
    },
  }),
  cmd({
    name: 'doc.revisions', summary: '리비전 목록', risk: 'R', positional: ['target'],
    args: z.object({ ...docArg, published: A.bool('확정본만'), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      const id = docId(a.target);
      return paged(ctx, 'v_revisions', { select: 'id,rev_no,version_no,title,change_note,created_at,created_by_name,published_at,published_by_name,publish_note,bytes,is_ai_author', desc: true,
        filters: { document_id: `eq.${id}`, version_no: a.published ? 'not.is.null' : undefined }, limit: a.limit, cursor: a.cursor, all: a.all });
    },
  }),
  cmd({
    name: 'doc.diff', summary: '두 리비전 비교 또는 로컬 파일 vs 기준(파일 경로를 주면)', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ target: z.string().min(1).describe('DOC-42 또는 pull한 파일'), from: revArg, to: revArg }),
    async run(ctx, a) {
      if (existsSync(a.target) && !/^(DOC-)?\d+$/i.test(a.target)) {
        const text = readText(a.target);
        if (/^\s*\{/.test(text)) {
          const { pt } = parseScene(text);
          if (!pt?.doc) throw usage('캔버스 파일에 pt.doc이 없습니다.');
          const base = await revByNo(ctx, pt.doc, pt.base_rev);
          return { data: { document_id: pt.doc, base_rev: pt.base_rev, ...diffScenes(base.content, text) } };
        }
        const { front, body } = split(text);
        if (!front) throw usage('머리말이 없는 파일입니다.');
        const base = await revByNo(ctx, front.pt_doc, front.pt_base_rev);
        const patch = createTwoFilesPatch(`DOC-${front.pt_doc}@r${front.pt_base_rev}`, a.target, toLf(base.content), body, '', '', { context: 3 });
        return { data: { document_id: front.pt_doc, base_rev: front.pt_base_rev, title_changed: base.title !== front.pt_title, unchanged: toLf(base.content) === body, patch } };
      }
      const d = await docRow(ctx, a.target, { deleted: true });
      const to = await revRow(ctx, d, a.to ?? 'head');
      const from = a.from !== undefined ? await revRow(ctx, d, a.from) : d.latest_published_rev_id ? await revRow(ctx, d, 'published') : to;
      const [fa, tb] = [await revContent(ctx, from.id), await revContent(ctx, to.id)];
      if (d.kind === 'canvas') return { data: { from: from.rev_no, to: to.rev_no, ...diffScenes(fa.content, tb.content) } };
      return { data: { from: from.rev_no, to: to.rev_no, title_changed: fa.title !== tb.title,
        patch: createTwoFilesPatch(`r${from.rev_no}`, `r${to.rev_no}`, toLf(fa.content), toLf(tb.content), '', '', { context: 3 }),
        tables: parseMarkdownTables(fa.content).length || parseMarkdownTables(tb.content).length ? diffTables(parseMarkdownTables(fa.content), parseMarkdownTables(tb.content)) : [] } };
    },
  }),
  cmd({
    name: 'doc.backlinks', summary: '이 문서를 참조하는 문서', risk: 'R', positional: ['target'], args: z.object(docArg),
    async run(ctx, a) { return { data: await ctx.api.read('get_doc_backlinks', { p_document_id: docId(a.target) }) }; },
  }),
  cmd({
    name: 'doc.unlinked', summary: '빌드 항목에 연결되지 않은 문서', risk: 'R',
    args: z.object({ limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) { return paged(ctx, 'v_unlinked_documents', { select: 'id,title,discipline,publish_state,latest_version_no,updated_at,updated_by_name', limit: a.limit, cursor: a.cursor, all: a.all }); },
  }),
  cmd({
    name: 'doc.issues', summary: '이 문서와 연결된 이슈', risk: 'R', positional: ['target'], args: z.object(docArg),
    async run(ctx, a) {
      const id = docId(a.target);
      const links = await ctx.api.select<{ issue_id: number }>('v_issue_spec_links', { select: 'issue_id,revision_id,linked_version_no,latest_version_no,is_outdated,created_at', document_id: `eq.${id}` });
      const issues = links.length ? await ctx.api.select('v_issues', { select: 'id,title,status,priority,type,assignee_name,build_name,version', id: `in.(${links.map((l) => l.issue_id).join(',')})`, deleted_at: 'is.null' }) : [];
      return { data: { links, issues } };
    },
  }),
  cmd({
    name: 'doc.blocks', summary: '본문 블록 목록(ID·해시·제목 경로)', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ ...docArg, rev: revArg }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      if (d.kind !== 'markdown') throw usage('마크다운 문서만 블록으로 나눕니다.');
      const rev = await revRow(ctx, d, a.rev);
      const c = await revContent(ctx, rev.id);
      const blocks = visible(decompose(toLf(c.content))).map((b) => ({ id: b.id, type: b.type, hash: b.hash, path: b.path.join('/'), preview: b.raw.trim().slice(0, 100) }));
      return { data: { document_id: d.id, base_rev: rev.rev_no, blocks } };
    },
  }),
  cmd({
    name: 'doc.section.get', summary: '제목 아래 섹션 본문', risk: 'R', untrusted: true, positional: ['target', 'heading'],
    args: z.object({ ...docArg, heading: z.string().min(1), rev: revArg }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const rev = await revRow(ctx, d, a.rev);
      const c = toLf((await revContent(ctx, rev.id)).content);
      const blocks = decompose(c);
      const h = findHeading(blocks, a.heading);
      const r = sectionRange(blocks, h);
      const body = c.slice(r.start, r.end);
      const { sha256 } = await import('../core/ids');
      return { data: { document_id: d.id, base_rev: rev.rev_no, heading: h.path.join('/'), hash: sha256(body).slice(0, 12), content: body } };
    },
  }),
  cmd({
    name: 'doc.section.set', summary: '섹션 하나만 바꿔 저장', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['target', 'heading'],
    args: z.object({ ...docArg, heading: z.string().min(1), body_file: z.string().describe('새 섹션 본문(제목 줄 포함, -는 표준 입력)'), base_rev: z.coerce.number().int().positive().optional().describe('기준 리비전(생략하면 현재)'), expect_hash: z.string().optional(), reason: A.reason, ignore_lease: A.bool('편집 임대 무시') }),
    async run(ctx, a) {
      return { data: await patchAndSave(ctx, a.target, a.base_rev, [{ op: 'replace_section', heading: a.heading, body: toLf(readText(a.body_file)), expect_hash: a.expect_hash }], a.reason, a.ignore_lease) };
    },
  }),
  cmd({
    name: 'doc.patch', summary: '블록 연산(replace, insert_before, insert_after, delete, replace_section)으로 저장', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['target'],
    examples: ['pt doc patch DOC-42 --ops ops.json --base-rev 3 --reason "표 갱신"'],
    args: z.object({ ...docArg, ops: z.union([z.string(), z.array(z.any())]).describe('연산 JSON 배열 또는 그 파일 경로'), base_rev: z.coerce.number().int().positive().optional(), reason: A.reason, ignore_lease: A.bool('편집 임대 무시') }),
    async run(ctx, a) {
      let ops: unknown = a.ops;
      if (typeof ops === 'string') { try { ops = JSON.parse(readText(ops)); } catch { throw usage('--ops는 JSON 배열이어야 합니다.'); } }
      if (ops && typeof ops === 'object' && !Array.isArray(ops) && Array.isArray((ops as { ops?: unknown }).ops)) ops = (ops as { ops: unknown[] }).ops;
      const parsed = z.array(z.discriminatedUnion('op', [
        z.object({ op: z.literal('replace'), id: z.string(), body: z.string(), expect_hash: z.string().optional() }),
        z.object({ op: z.literal('insert_before'), id: z.string(), body: z.string(), expect_hash: z.string().optional() }),
        z.object({ op: z.literal('insert_after'), id: z.string(), body: z.string(), expect_hash: z.string().optional() }),
        z.object({ op: z.literal('delete'), id: z.string(), expect_hash: z.string().optional() }),
        z.object({ op: z.literal('replace_section'), heading: z.string(), body: z.string(), expect_hash: z.string().optional() }),
      ])).min(1).max(100).safeParse(ops);
      if (!parsed.success) throw usage(`연산 형식이 올바르지 않습니다: ${parsed.error.issues[0]?.message}`);
      return { data: await patchAndSave(ctx, a.target, a.base_rev, parsed.data.map((o) => ('body' in o ? { ...o, body: toLf(o.body) } : o)) as PatchOp[], a.reason, a.ignore_lease) };
    },
  }),
  cmd({
    name: 'doc.lint', summary: '앱 블록 편집기가 바꿀 수 있는 문법·크기·충돌 표식 검사(파일 또는 DOC)', risk: 'R', positional: ['target'],
    args: z.object({ target: z.string().min(1) }),
    async run(ctx, a) {
      let body: string;
      if (existsSync(a.target) && !/^(DOC-)?\d+$/i.test(a.target)) body = split(readText(a.target)).body;
      else { const d = await docRow(ctx, a.target); body = toLf((await revContent(ctx, d.head_rev_id)).content); }
      const tables = parseMarkdownTables(body);
      return { data: { warnings: lint(body), conflict_markers: hasConflictMarkers(body), bytes: Buffer.byteLength(body), tables: tables.length, blocks_ok: (() => { try { decompose(body); return true; } catch { return false; } })() } };
    },
  }),
  cmd({
    name: 'doc.create', summary: '새 기획서(마크다운). --template으로 템플릿 본문 사용', risk: 'W', cap: 'doc.write', human: 'editor',
    args: z.object({ title: z.string().min(1), discipline: DISC.default('common'), parent: A.optRef('상위 DOC'), body_file: z.string().optional(), template: z.string().optional().describe('템플릿 ID 또는 이름'), reason: A.reason }),
    async run(ctx, a) {
      let content = a.body_file ? toLf(readText(a.body_file)) : '';
      let kind = 'markdown';
      if (a.template) {
        const t = await templateRow(ctx, a.template);
        kind = t.kind;
        if (!a.body_file) content = t.body;
      }
      if (kind === 'canvas') throw usage('캔버스 템플릿은 pt canvas create를 쓰세요.');
      const me = await ctx.me();
      checkSize(ctx, 'markdown', content, !!me.is_ai);
      const reason = await requireReason(ctx, a.reason);
      const r = await ctx.write<{ id: number; rev_no: number }>('create_document_v2', { p: { title: a.title, discipline: a.discipline, parent_id: a.parent ? docId(a.parent) : null, content, kind, reason: reason ?? null, request_id: ctx.ids.peek() } });
      return { data: { ...r, key: `DOC-${r.id}` } };
    },
  }),
  cmd({
    name: 'doc.meta', summary: '상위 문서·직군 바꾸기', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['target'],
    args: z.object({ ...docArg, parent: z.string().optional().describe('상위 DOC(최상위로 옮기려면 none)'), discipline: DISC.optional() }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const parent = a.parent === undefined ? d.parent_id : a.parent === 'none' ? null : docId(a.parent);
      await ctx.write('update_document_meta', { p_id: d.id, p_parent_id: parent, p_discipline: a.discipline ?? d.discipline });
      return { data: { id: d.id, parent_id: parent, discipline: a.discipline ?? d.discipline } };
    },
  }),
  cmd({
    name: 'doc.plan', summary: '담당자·마감일', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['target'],
    args: z.object({ ...docArg, assignee: z.string().optional().describe('사용자(지우려면 none)'), due: A.optDate('마감일') }),
    async run(ctx, a) {
      const id = docId(a.target);
      const [cur] = await ctx.api.select<{ assignee_id: string | null; due_date: string | null }>('v_documents', { select: 'assignee_id,due_date', id: `eq.${id}` });
      if (!cur) throw new PtError('NOT_FOUND', `DOC-${id}을(를) 찾을 수 없습니다.`);
      const assignee = a.assignee === undefined ? cur.assignee_id : a.assignee === 'none' ? null : await userIdOf(ctx, a.assignee);
      const due = a.due === undefined ? cur.due_date : a.due === 'none' ? null : a.due;
      await ctx.write('update_document_meta_v2', { p: { id, assignee_id: assignee, due_date: due } });
      return { data: { id, assignee_id: assignee, due_date: due } };
    },
  }),
  cmd({
    name: 'doc.move', summary: '같은 상위 안에서 위·아래', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['target', 'direction'],
    args: z.object({ ...docArg, direction: z.enum(['up', 'down']) }),
    async run(ctx, a) {
      const id = docId(a.target);
      await ctx.write('move_document', { p_id: id, p_direction: a.direction });
      return { data: { id, direction: a.direction } };
    },
  }),
  cmd({
    name: 'doc.reorder', summary: '형제 문서 순서(전체 ID 목록)', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['parent', 'ids'],
    args: z.object({ parent: z.string().describe('상위 DOC 또는 root'), ids: A.list('DOC ID 순서') }),
    async run(ctx, a) {
      const parent = a.parent === 'root' || a.parent === 'none' ? null : docId(a.parent);
      const ids = (a.ids ?? []).map(docId);
      await ctx.write('reorder_documents', { p_parent_id: parent, p_ids: ids });
      return { data: { parent_id: parent, ids } };
    },
  }),
  cmd({
    name: 'doc.publish', summary: '리비전 확정(--rev 필수). 미해결 질문·열린 검토·AI 리비전을 경고', risk: 'D', cap: 'doc.publish', human: 'editor', positional: ['target'],
    args: z.object({ ...docArg, rev: z.coerce.number().int().positive().describe('확정할 rev_no(필수)'), note: z.string().trim().min(1).max(2000).describe('확정 메모') }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const rev = await revRow(ctx, d, a.rev);
      const [questions, reviews] = await Promise.all([
        ctx.api.select('comments', { select: 'id', target_type: 'eq.revision', target_id: `eq.${rev.id}`, kind: 'eq.question', resolved_at: 'is.null', deleted_at: 'is.null', limit: '50' }),
        ctx.api.select('v_revision_reviews', { select: 'id,reviewer_name,state', document_id: `eq.${d.id}`, state: 'eq.pending', limit: '50' }),
      ]);
      const warns: string[] = [];
      if (questions.length) warns.push(`미해결 질문 ${questions.length}개`);
      if (reviews.length) warns.push(`열린 검토 요청 ${reviews.length}개`);
      if (rev.ai_delegator) warns.push('AI가 쓴 리비전');
      if (rev.rev_no !== d.head_rev_no) warns.push(`최신이 아닌 리비전(r${rev.rev_no}, 최신 r${d.head_rev_no})`);
      warns.forEach((w) => ctx.warn(w));
      ctx.dryPlan({ warnings: warns });
      const r = await ctx.write('publish_document', { p_id: d.id, p_rev_no: rev.rev_no, p_publish_note: a.note }, { summary: `DOC-${d.id} r${rev.rev_no} 확정${warns.length ? ` (주의: ${warns.join(', ')})` : ''}`, target: `DOC-${d.id}` });
      return { data: r };
    },
  }),
  cmd({
    name: 'doc.delete', summary: '기획서 삭제(비관리자는 본인 문서만)', risk: 'D', cap: 'doc.delete', human: 'editor', positional: ['target'],
    args: z.object({ ...docArg, reason: A.reasonReq }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const impact = await ctx.api.read('get_delete_impact', { p_type: 'document', p_id: d.id });
      ctx.dryPlan({ impact });
      const r = await ctx.write('delete_document_v2', { p_id: d.id, p_reason: a.reason }, { summary: `DOC-${d.id} '${d.title}' 삭제. 영향: ${JSON.stringify(impact)}`, target: `DOC-${d.id}` });
      return { data: { deleted: d.id, impact, result: r } };
    },
  }),
  cmd({
    name: 'doc.restore', summary: '삭제된 기획서 복원(admin)', risk: 'D', cap: 'doc.delete', human: 'admin', positional: ['target'],
    args: z.object({ ...docArg, reason: A.reasonReq }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target, { deleted: true });
      await ctx.write('restore_document', { p_id: d.id, p_reason: a.reason }, { summary: `DOC-${d.id} '${d.title}' 복원`, target: `DOC-${d.id}` });
      return { data: { restored: d.id } };
    },
  }),
  cmd({
    name: 'doc.impact', summary: '삭제 영향 미리 보기', risk: 'R', positional: ['target'],
    args: z.object({ target: z.string().min(1).describe('DOC-1, ITEM-2, ISSUE-3, BUILD-0.0.4'), type: z.enum(['document', 'item', 'build', 'category', 'issue']).optional() }),
    async run(ctx, a) {
      const m = /^(DOC|ITEM|ISSUE|BUILD)-(.+)$/i.exec(a.target);
      const map: Record<string, string> = { DOC: 'document', ITEM: 'item', ISSUE: 'issue', BUILD: 'build' };
      const type = a.type ?? (m ? map[m[1].toUpperCase()] : 'document');
      let id: number;
      if (type === 'build') id = (await (await import('../core/resolve')).buildRef(ctx, m ? m[2] : a.target)).id;
      else id = Number((m ? m[2] : a.target).replace('#', ''));
      if (!Number.isSafeInteger(id) || id < 1) throw usage('대상 ID가 올바르지 않습니다.');
      return { data: { type, id, impact: await ctx.api.read('get_delete_impact', { p_type: type, p_id: id }) } };
    },
  }),
  // ── 편집 임대 ──
  cmd({
    name: 'doc.lease.get', summary: '편집 임대 상태', risk: 'R', positional: ['target'], args: z.object(docArg),
    async run(ctx, a) {
      const rows = await ctx.api.select('v_edit_leases', { select: 'document_id,user_id,holder_name,client_label,acquired_at,renewed_at,expires_at,is_active', document_id: `eq.${docId(a.target)}` });
      return { data: rows[0] ?? null };
    },
  }),
  cmd({
    name: 'doc.lease.acquire', summary: '편집 임대 얻기(3분, 토큰은 출력하지 않음)', risk: 'W', cap: 'lease', human: '사람 멤버', positional: ['target'], args: z.object(docArg),
    async run(ctx, a) {
      const r = await ctx.write<Record<string, unknown>>('acquire_edit_lease', { p_document_id: docId(a.target), p_client_label: 'cli' }, { receipt: false });
      return { data: { ...r, token: undefined, note: '토큰은 같은 명령 안에서만 씁니다. canvas push는 임대를 스스로 얻고 놓습니다.' } };
    },
  }),
  cmd({
    name: 'doc.lease.release', summary: '내 편집 임대 놓기(최신 토큰 없이: 만료로 정리)', risk: 'W', cap: 'lease', human: '사람 멤버', positional: ['target'],
    args: z.object({ ...docArg, token: z.string().uuid().optional() }),
    async run(ctx, a) {
      if (!a.token) throw usage('CLI는 임대 토큰을 저장하지 않습니다. 3분 뒤 만료되거나 앱에서 놓으세요. canvas push는 자동으로 놓습니다.');
      await ctx.write('release_edit_lease', { p_document_id: docId(a.target), p_token: a.token }, { receipt: false });
      return { data: { released: true } };
    },
  }),
  cmd({
    name: 'doc.lease.take-over', summary: '다른 사람의 편집 임대 넘겨받기', risk: 'D', cap: 'lease', human: '사람 멤버', positional: ['target'],
    args: z.object({ ...docArg, reason: A.reasonReq }),
    async run(ctx, a) {
      const id = docId(a.target);
      const r = await ctx.write<Record<string, unknown>>('take_over_edit_lease', { p_document_id: id, p_reason: a.reason, p_client_label: 'cli' }, { summary: `DOC-${id}의 편집 임대를 넘겨받습니다. 상대의 저장되지 않은 편집이 막힐 수 있습니다.` });
      return { data: { ...r, token: undefined } };
    },
  }),
  // ── 캔버스 ──
  cmd({
    name: 'canvas.pull', summary: '캔버스 JSON 받기("pt" 머리 포함)', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ ...docArg, rev: revArg, out: z.string().optional(), o: z.string().optional() }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      if (d.kind !== 'canvas') throw usage(`DOC-${d.id}은(는) 캔버스가 아닙니다.`);
      const rev = await revRow(ctx, d, a.rev);
      const out = a.out ?? a.o;
      const r = await pullCanvas(ctx, d, rev, out);
      return { data: out ? { file: out, document_id: d.id, rev_no: rev.rev_no } : JSON.parse(r.text) };
    },
  }),
  cmd({
    name: 'canvas.summary', summary: '캔버스 요약(요소 종류·글자)', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ target: z.string().min(1).describe('DOC-42 또는 파일'), rev: revArg }),
    async run(ctx, a) {
      if (existsSync(a.target) && !/^(DOC-)?\d+$/i.test(a.target)) return { data: summarize(readText(a.target)) };
      const d = await docRow(ctx, a.target);
      const rev = await revRow(ctx, d, a.rev);
      return { data: { document_id: d.id, rev_no: rev.rev_no, ...summarize((await revContent(ctx, rev.id)).content) } };
    },
  }),
  cmd({
    name: 'canvas.validate', summary: '캔버스 파일 검사(앱과 같은 규칙, 서버 호출 없음)', risk: 'R', auth: false, positional: ['file'],
    args: z.object({ file: z.string().min(1) }),
    async run(_ctx, a) {
      const { scene, pt } = parseScene(readText(a.file));
      const v = validateScene(scene, pt?.doc);
      return { data: { ok: true, bytes: v.bytes, warnings: v.warnings } };
    },
  }),
  cmd({
    name: 'canvas.diff', summary: '캔버스 요소 단위 비교(파일 vs 기준, 또는 두 리비전)', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ target: z.string().min(1), from: revArg, to: revArg }),
    async run(ctx, a) {
      if (existsSync(a.target) && !/^(DOC-)?\d+$/i.test(a.target)) {
        const text = readText(a.target);
        const { pt } = parseScene(text);
        if (!pt?.doc) throw usage('파일에 pt.doc이 없습니다.');
        return { data: { document_id: pt.doc, base_rev: pt.base_rev, ...diffScenes((await revByNo(ctx, pt.doc, pt.base_rev)).content, text) } };
      }
      const d = await docRow(ctx, a.target);
      const to = await revRow(ctx, d, a.to ?? 'head');
      const from = await revRow(ctx, d, a.from ?? (d.latest_published_rev_id ? 'published' : 'head'));
      return { data: { from: from.rev_no, to: to.rev_no, ...diffScenes((await revContent(ctx, from.id)).content, (await revContent(ctx, to.id)).content) } };
    },
  }),
  cmd({
    name: 'canvas.push', summary: '캔버스 저장(임대 획득 → 저장 → 해제)', risk: 'W', cap: 'doc.canvas', human: 'editor', positional: ['file'],
    args: z.object({ file: z.string().min(1), reason: A.reason }),
    async run(ctx, a) { return { data: await canvasPush(ctx, a.file, a.reason) }; },
  }),
  cmd({
    name: 'canvas.create', summary: '새 캔버스 문서(빈 장면 또는 파일)', risk: 'W', cap: 'doc.canvas', human: 'editor',
    args: z.object({ title: z.string().min(1), discipline: DISC.default('common'), parent: A.optRef('상위 DOC'), file: z.string().optional().describe('장면 JSON'), template: z.string().optional(), reason: A.reason }),
    async run(ctx, a) {
      const { createEmptyCanvasJson } = await import('../../../app/src/canvas/canvasCodec');
      let json = createEmptyCanvasJson();
      if (a.template) {
        const t = await templateRow(ctx, a.template);
        if (t.kind !== 'canvas') throw usage('마크다운 템플릿입니다. pt doc create를 쓰세요.');
        json = t.body || json;
      }
      if (a.file) json = validateScene(parseScene(readText(a.file)).scene).json;
      checkSize(ctx, 'canvas', json, true);
      const reason = await requireReason(ctx, a.reason);
      const r = await ctx.write<{ id: number }>('create_document_v2', { p: { title: a.title, discipline: a.discipline, parent_id: a.parent ? docId(a.parent) : null, content: json, kind: 'canvas', reason: reason ?? null, request_id: ctx.ids.peek() } });
      return { data: { ...r, key: `DOC-${r.id}` } };
    },
  }),
  // ── 표·DataTable ──
  cmd({
    name: 'table.list', summary: '문서 안 마크다운 표 목록', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ ...docArg, rev: revArg }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const rev = await revRow(ctx, d, a.rev);
      const t = parseMarkdownTables((await revContent(ctx, rev.id)).content);
      return { data: t.map((x, i) => ({ index: i, name: x.name, columns: x.header, rows: x.rows.length })) };
    },
  }),
  cmd({
    name: 'table.get', summary: '표 하나(이름 또는 순번)', risk: 'R', untrusted: true, positional: ['target', 'table'],
    args: z.object({ ...docArg, table: z.string().describe('표 이름 또는 순번'), rev: revArg, as: z.enum(['json', 'csv', 'markdown']).default('json') }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const rev = await revRow(ctx, d, a.rev);
      const t = pickTable(parseMarkdownTables((await revContent(ctx, rev.id)).content), a.table);
      if (a.as === 'csv') { const { rowsToCsv } = await import('../../../app/src/lib/tables'); return { data: { csv: rowsToCsv([t.header, ...t.rows]) } }; }
      if (a.as === 'markdown') return { data: { markdown: rowsToMarkdown([t.header, ...t.rows]).markdown } };
      return { data: t };
    },
  }),
  cmd({
    name: 'table.diff', summary: '두 리비전의 표 비교', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ ...docArg, from: revArg, to: revArg }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const to = await revRow(ctx, d, a.to ?? 'head');
      const from = await revRow(ctx, d, a.from ?? (d.latest_published_rev_id ? 'published' : 'head'));
      return { data: { from: from.rev_no, to: to.rev_no, diff: diffTables(parseMarkdownTables((await revContent(ctx, from.id)).content), parseMarkdownTables((await revContent(ctx, to.id)).content)) } };
    },
  }),
  cmd({
    name: 'table.set', summary: '표 하나를 CSV·TSV·JSON 행으로 바꿔 저장', risk: 'W', cap: 'doc.write', human: 'editor', positional: ['target', 'table'],
    args: z.object({ ...docArg, table: z.string(), file: z.string().describe('CSV/TSV 또는 JSON(2차원 배열)'), base_rev: z.coerce.number().int().positive().optional(), reason: A.reason }),
    async run(ctx, a) {
      const raw = readText(a.file);
      let rows: string[][];
      if (/^\s*\[/.test(raw)) rows = JSON.parse(raw);
      else { const { parseTsv } = await import('../../../app/src/lib/tables'); rows = parseTsv(raw.includes('\t') ? raw : raw.split(/\r?\n/).filter(Boolean).map((l) => l.split(',').join('\t')).join('\n')); }
      if (!Array.isArray(rows) || !rows.every((r) => Array.isArray(r))) throw usage('표 행은 2차원 배열이어야 합니다.');
      const md = rowsToMarkdown(rows.map((r) => r.map(String)));
      if (md.truncated) ctx.warn('표 상한(500행·40열·칸 500자)을 넘어 잘랐습니다.');
      const d = await docRow(ctx, a.target);
      const base = a.base_rev ?? d.head_rev_no;
      const c = toLf((await revByNo(ctx, d.id, base)).content);
      const tables = parseMarkdownTables(c);
      const t = pickTable(tables, a.table);
      const idx = tables.indexOf(t);
      const blocks = decompose(c).filter((b) => b.type === 'table');
      if (!blocks[idx]) throw new PtError('INVALID', '표 위치를 찾지 못했습니다.');
      return { data: await patchAndSave(ctx, a.target, base, [{ op: 'replace', id: blocks[idx].id, body: md.markdown, expect_hash: blocks[idx].hash }], a.reason) };
    },
  }),
  cmd({
    name: 'datatable.check', summary: 'UE5 DataTable 검사(확정본, Name 키·중복·필수·숫자·범위)', risk: 'R', untrusted: true, positional: ['target'],
    args: z.object({ ...docArg, table: z.string().optional(), rev: revArg }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const rev = await revRow(ctx, d, a.rev ?? 'published');
      const tables = parseMarkdownTables((await revContent(ctx, rev.id)).content);
      const chosen = a.table ? [pickTable(tables, a.table)] : tables;
      return { data: { rev_no: rev.rev_no, version_no: rev.version_no, tables: chosen.map((t) => { const r = validateDataTable(t); return { name: r.name, rows: r.rows.length, columns: r.columns, issues: r.issues }; }) } };
    },
  }),
  cmd({
    name: 'datatable.export', summary: 'UE5 DataTable JSON/CSV 내보내기(확정본, 오류 있으면 거부, 앱과 같은 파일 이름)', risk: 'R', untrusted: true, positional: ['target', 'table'],
    args: z.object({ ...docArg, table: z.string(), format: z.enum(['json', 'csv']).default('json'), out_dir: z.string().optional().describe('파일로 쓸 폴더') }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target);
      const rev = await revRow(ctx, d, 'published');
      const r = validateDataTable(pickTable(parseMarkdownTables((await revContent(ctx, rev.id)).content), a.table));
      const errors = r.issues.filter((i) => i.level === 'error');
      if (errors.length) throw new PtError('INVALID', `DataTable 오류 ${errors.length}개가 있어 내보내지 않습니다.`, { details: { issues: errors.slice(0, 50) } });
      const body = a.format === 'json' ? toDataTableJson(r) : toDataTableCsv(r);
      const name = dataTableFileName(r.name, d.id, rev.version_no ?? 0, a.format);
      if (a.out_dir) {
        const { join } = await import('node:path');
        writeFileSync(join(a.out_dir, name), body, 'utf8');
        return { data: { file: join(a.out_dir, name), rows: r.rows.length } };
      }
      return { data: { file_name: name, content: body, rows: r.rows.length } };
    },
  }),
];

function pickTable<T extends { name: string }>(tables: T[], ref: string): T {
  if (/^\d+$/.test(ref) && tables[Number(ref)]) return tables[Number(ref)];
  const hits = tables.filter((t) => t.name === ref);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new PtError('AMBIGUOUS', `이름이 '${ref}'인 표가 여러 개입니다. 순번을 쓰세요.`, { details: { candidates: tables.map((t, i) => ({ index: i, name: t.name })) } });
  throw new PtError('NOT_FOUND', `표 '${ref}'을(를) 찾을 수 없습니다.`, { details: { tables: tables.map((t, i) => ({ index: i, name: t.name })) } });
}

async function templateRow(ctx: Ctx, ref: string): Promise<{ id: number; name: string; kind: string; body: string }> {
  const q = /^\d+$/.test(ref) ? { id: `eq.${ref}` } : { name: `eq.${ref}` };
  return ctx.api.one('doc_templates', { select: 'id,name,kind,body', ...q }, `템플릿 ${ref}`);
}

async function patchAndSave(ctx: Ctx, target: string, baseRev: number | undefined, ops: PatchOp[], reason?: string, ignoreLease?: boolean) {
  const d = await docRow(ctx, target);
  if (d.kind !== 'markdown') throw usage('마크다운 문서만 패치합니다.');
  const base = baseRev ?? d.head_rev_no;
  const c = await revByNo(ctx, d.id, base);
  const eol = eolOf(c.content);
  const before = toLf(c.content);
  const after = applyPatch(before, ops);
  if (after === before) return { document_id: d.id, rev_no: d.head_rev_no, unchanged: true };
  const me = await ctx.me();
  const content = withEol(after, eol);
  checkSize(ctx, 'markdown', content, !!me.is_ai);
  checkScenario(c.content, content);
  reason = await requireReason(ctx, reason);
  await checkLease(ctx, d, ignoreLease);
  const r = await save(ctx, d, base, c.title, content, reason);
  return { document_id: d.id, base_rev: base, ...r };
}
