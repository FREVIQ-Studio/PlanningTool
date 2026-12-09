// 대상 키 해석 (docs/DESIGN-ai-cli.md 4.2): 빌드 이름·ID, DOC-42, ITEM-45, ISSUE-311, 사용자 me·UUID·표시 이름·이메일(관리자)
import type { Ctx } from './context';
import { PtError, usage } from './errors';
import { UUID_RE } from './ids';

function num(ref: string, prefix: string, what: string): number {
  const m = new RegExp(`^(?:${prefix}-)?([1-9]\\d{0,17})$`, 'i').exec(ref.trim());
  if (!m) throw usage(`${what} 키 형식이 올바르지 않습니다: ${ref} (예: ${prefix}-42 또는 42)`);
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n)) throw usage(`${what} ID가 너무 큽니다.`);
  return n;
}

export const docId = (ref: string) => num(ref, 'DOC', '기획서');
export const itemId = (ref: string) => num(ref, 'ITEM', '빌드 항목');
export const issueId = (ref: string) => num(ref, 'ISSUE', '이슈');
export const plainId = (ref: string, what: string) => num(ref, '#?', what);

export function ambiguous(what: string, candidates: unknown[]): PtError {
  return new PtError('AMBIGUOUS', `${what}이(가) 여러 개입니다. 더 정확히 지정하세요.`, { details: { candidates } });
}

export interface BuildRow { id: number; name: string; status: string; title: string | null }

export async function buildRef(ctx: Ctx, ref: string): Promise<BuildRow> {
  const r = ref.trim().replace(/^BUILD-/i, '');
  const cols = 'id,name,status,title';
  if (/^#?\d+$/.test(r) && !/^\d+\.\d+/.test(r)) {
    const id = Number(r.replace('#', ''));
    const byName = await ctx.api.select<BuildRow>('builds', { select: cols, name: `eq.${r}`, limit: '1' });
    if (byName.length) return byName[0];
    return ctx.api.one<BuildRow>('builds', { select: cols, id: `eq.${id}` }, `빌드 ${ref}`);
  }
  return ctx.api.one<BuildRow>('builds', { select: cols, name: `eq.${r}` }, `빌드 ${ref}`);
}

export async function buildIdOf(ctx: Ctx, ref: string | undefined): Promise<number | undefined> {
  return ref === undefined ? undefined : (await buildRef(ctx, ref)).id;
}

export interface UserRow { id: string; display_name: string; role: string; status: string; is_ai: boolean }

export async function userRef(ctx: Ctx, ref: string): Promise<UserRow> {
  const r = ref.trim();
  const cols = 'id,display_name,role,status,is_ai';
  if (r === 'me') {
    const me = await ctx.me();
    return { id: me.id, display_name: me.display_name, role: me.role, status: me.status, is_ai: !!me.is_ai };
  }
  if (UUID_RE.test(r)) {
    const rows = await ctx.api.select<UserRow>('profiles', { select: cols, id: `eq.${r.toLowerCase()}` });
    if (rows.length) return rows[0];
    // 승인 대기·비활성 사용자는 profiles 읽기 정책에 안 보인다 → 관리자 목록에서 찾는다
    const users = await ctx.api.rpc<Array<UserRow & { email: string }>>('list_users_admin').catch(() => [] as Array<UserRow & { email: string }>);
    const hit = users.find((u) => u.id === r.toLowerCase());
    if (!hit) throw new PtError('NOT_FOUND', `사용자 ${r}을(를) 찾을 수 없거나 볼 권한이 없습니다.`);
    return { id: hit.id, display_name: hit.display_name, role: hit.role, status: hit.status, is_ai: hit.role === 'ai_drafter' };
  }
  if (r.includes('@')) {
    const users = await ctx.api.rpc<Array<UserRow & { email: string }>>('list_users_admin').catch((e) => {
      if (e instanceof PtError && e.code === 'FORBIDDEN') throw usage('이메일로 사용자를 찾는 것은 관리자만 할 수 있습니다. 표시 이름이나 UUID를 쓰세요.');
      throw e;
    });
    const hit = users.filter((u) => u.email?.toLowerCase() === r.toLowerCase());
    if (!hit.length) throw new PtError('NOT_FOUND', `사용자 ${r}을(를) 찾을 수 없습니다.`);
    return { id: hit[0].id, display_name: hit[0].display_name, role: hit[0].role, status: hit[0].status, is_ai: hit[0].role === 'ai_drafter' };
  }
  const rows = await ctx.api.select<UserRow>('profiles', { select: cols, display_name: `eq.${r}`, deleted_at: 'is.null', limit: '5' });
  if (rows.length === 1) return rows[0];
  if (rows.length > 1) throw ambiguous(`표시 이름 '${r}'인 사용자`, rows.map((u) => ({ id: u.id, display_name: u.display_name, role: u.role })));
  const like = await ctx.api.select<UserRow>('profiles', { select: cols, display_name: `ilike.*${r.replace(/[*%,()]/g, '')}*`, deleted_at: 'is.null', limit: '5' });
  if (like.length === 1) return like[0];
  if (like.length > 1) throw ambiguous(`'${r}'와(과) 비슷한 사용자`, like.map((u) => ({ id: u.id, display_name: u.display_name })));
  throw new PtError('NOT_FOUND', `사용자 ${r}을(를) 찾을 수 없습니다.`);
}

export async function userIdOf(ctx: Ctx, ref: string | undefined): Promise<string | undefined> {
  return ref === undefined ? undefined : (await userRef(ctx, ref)).id;
}

export interface DocRow { id: number; title: string; kind: string; head_rev_no: number; head_rev_id: number; latest_published_rev_id: number | null; deleted_at: string | null; discipline: string; parent_id: number | null }

export async function docRow(ctx: Ctx, ref: string, opts: { deleted?: boolean } = {}): Promise<DocRow> {
  const id = docId(ref);
  const d = await ctx.api.one<DocRow>('v_documents', { select: 'id,title,kind,head_rev_no,head_rev_id,latest_published_rev_id,deleted_at,discipline,parent_id', id: `eq.${id}` }, `기획서 DOC-${id}`);
  if (d.deleted_at && !opts.deleted) {
    throw new PtError('NOT_FOUND', `DOC-${id}은(는) 삭제된 기획서입니다.`, { details: { deleted_at: d.deleted_at },
      next: [{ command: 'doc.restore', args: { target: `DOC-${id}` }, cli: `pt doc restore DOC-${id} --reason "…" --yes` }] });
  }
  return d;
}

export interface RevRow { id: number; document_id: number; rev_no: number; title: string; version_no: number | null; published_at: string | null; created_at: string; created_by: string; ai_delegator: string | null }

// --rev: 숫자(rev_no), head, published, vN(확정 버전)
export async function revRow(ctx: Ctx, doc: DocRow, rev: string | number | undefined): Promise<RevRow> {
  const cols = 'id,document_id,rev_no,title,version_no,published_at,created_at,created_by,ai_delegator';
  const r = rev === undefined ? 'head' : String(rev).trim();
  if (r === 'head') return ctx.api.one<RevRow>('v_revisions', { select: cols, id: `eq.${doc.head_rev_id}` }, `DOC-${doc.id}의 현재 리비전`);
  if (r === 'published') {
    if (!doc.latest_published_rev_id) throw new PtError('NOT_FOUND', `DOC-${doc.id}에는 확정본이 없습니다.`);
    return ctx.api.one<RevRow>('v_revisions', { select: cols, id: `eq.${doc.latest_published_rev_id}` }, `DOC-${doc.id}의 확정본`);
  }
  const v = /^v([1-9]\d*)$/i.exec(r);
  if (v) return ctx.api.one<RevRow>('v_revisions', { select: cols, document_id: `eq.${doc.id}`, version_no: `eq.${v[1]}` }, `DOC-${doc.id} v${v[1]}`);
  if (!/^r?[1-9]\d*$/i.test(r)) throw usage('--rev는 숫자(rev_no), rN, vN(확정 버전), head, published 중 하나입니다.');
  return ctx.api.one<RevRow>('v_revisions', { select: cols, document_id: `eq.${doc.id}`, rev_no: `eq.${r.replace(/^r/i, '')}` }, `DOC-${doc.id} r${r}`);
}
