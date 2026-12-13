// 나란히 보기에서 어떤 버전을 무엇이라고 부를지. 최신본을 기준이라고 부르지 않도록 이름을 여기서만 정한다.
import type { DocumentRow, IssueDetailRow, IssueSpecLinkRow } from '../lib/types';

export interface IssueRef { docId: number; title: string; /** 이슈·항목에 고정된 확정 버전. 없으면 기준이 없다 */ base: number | null; from: 'issue' | 'item' | 'picked' }

/** 이슈에 딸린 기획서: 이슈에 직접 연결한 것 먼저, 그다음 연결 항목의 고정 버전. 삭제된 기획서는 뺀다 */
export function issueRefs(issue: Pick<IssueDetailRow, 'item_document_id' | 'item_pinned_version_no' | 'item_title'>, specs: IssueSpecLinkRow[], docs: DocumentRow[]): IssueRef[] {
  const out: IssueRef[] = specs.filter((s) => !s.document_deleted_at)
    .map((s) => ({ docId: s.document_id, title: s.document_title, base: s.linked_version_no, from: 'issue' }));
  const id = issue.item_document_id;
  if (id && !out.some((r) => r.docId === id)) {
    const doc = docs.find((d) => d.id === id);
    if (!doc?.deleted_at) out.push({ docId: id, title: doc?.title ?? issue.item_title ?? `DOC-${id}`, base: issue.item_pinned_version_no, from: 'item' });
  }
  return out;
}

export interface VersionChoice { value: string; label: string }
/** 고를 수 있는 버전. 기준이 없으면 "참고"라고 쓴다 */
export function refChoices(ref: IssueRef, latest: number | null): VersionChoice[] {
  const base = ref.base ? [{ value: `v${ref.base}`, label: `${ref.from === 'item' ? '항목 기준' : '기준'} v${ref.base}` }] : [];
  if (latest && latest !== ref.base) base.push({ value: `v${latest}`, label: ref.base ? `최신 v${latest}` : `참고 · 최신 v${latest}` });
  if (!base.length) base.push({ value: 'draft', label: '참고 · 확정 전 초안' });
  return base;
}

/** 주소의 12, 12@v3, 12@draft */
export interface SideTarget { docId: number; ver: string | null }
export function parseSide(raw: string | null): SideTarget | null {
  const m = /^([1-9]\d{0,14})(?:@(v[1-9]\d{0,8}|draft))?$/.exec(raw ?? '');
  return m ? { docId: Number(m[1]), ver: m[2] ?? null } : null;
}
export const formatSide = (t: SideTarget) => `${t.docId}${t.ver ? `@${t.ver}` : ''}`;
