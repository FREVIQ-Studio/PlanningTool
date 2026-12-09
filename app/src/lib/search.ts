// Ctrl+K 검색 (v0.4.0): search_v2(필터·댓글·첨부·제목 우선), 최근 본 항목, 오프라인 로컬 검색.
import { rpc } from './api';
import type { Build, BuildItem, DocumentRow, SearchRow } from './types';

export type SearchKind = 'build' | 'item' | 'document' | 'issue' | 'comment' | 'attachment';
export interface SearchHit {
  kind: SearchKind; id: number | null; title: string; subtitle: string; snippet: string | null;
  is_draft: boolean; deleted: boolean; path: string; rank: number; build_id: number | null; discipline: string | null;
}
export interface SearchFilter { kinds?: SearchKind[]; build_id?: number | null; discipline?: string | null }

export const SEARCH_KIND_LABEL: Record<SearchKind, string> = {
  build: '빌드', item: '항목', document: '기획서', issue: '이슈', comment: '댓글', attachment: '첨부',
};
const OLD_PATH = { build: 'builds', item: 'items', document: 'docs', issue: 'issues' } as const;

export function fromLegacy(r: SearchRow, q: string): SearchHit {
  return { ...r, path: `/${OLD_PATH[r.kind]}/${r.id}`, rank: titleRank(r.title, q), build_id: null, discipline: null };
}

// 0 정확히 같음, 1 앞부분 일치, 2 제목에 포함, 3 본문만 (서버 app.title_rank와 같은 규칙)
export function titleRank(title: string, q: string): number {
  const t = title.trim().toLowerCase(), k = q.trim().toLowerCase();
  if (!k) return 3;
  if (t === k) return 0;
  if (t.startsWith(k)) return 1;
  return t.includes(k) ? 2 : 3;
}

function cleanFilter(f: SearchFilter) {
  const out: Record<string, unknown> = {};
  if (f.kinds?.length) out.kinds = f.kinds;
  if (f.build_id) out.build_id = f.build_id;
  if (f.discipline) out.discipline = f.discipline;
  return out;
}

// 서버가 아직 v0.4.0 DB가 아니면 예전 search로 찾고 필터는 화면에서 적용한다.
export async function searchRemote(q: string, filter: SearchFilter): Promise<SearchHit[]> {
  try {
    return await rpc<SearchHit[]>('search_v2', { p_q: q, p_filter: cleanFilter(filter) });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== 'PGRST202' && code !== '42883') throw error;
    const rows = (await rpc<SearchRow[]>('search', { p_q: q })).map((r) => fromLegacy(r, q));
    return applyFilter(rows, filter).sort((a, b) => a.rank - b.rank);
  }
}

export function applyFilter(rows: SearchHit[], f: SearchFilter): SearchHit[] {
  return rows.filter((r) => (!f.kinds?.length || f.kinds.includes(r.kind))
    && (!f.build_id || r.build_id === f.build_id || (r.kind === 'build' && r.id === f.build_id))
    && (!f.discipline || r.discipline === f.discipline));
}

// 오프라인: 이 PC 캐시에 있는 빌드·항목·기획서 제목만 찾는다.
export function searchLocal(q: string, filter: SearchFilter, data: { builds?: Build[]; items?: BuildItem[]; documents?: DocumentRow[] }): SearchHit[] {
  const k = q.trim().toLowerCase();
  if (!k) return [];
  const hit = (h: Omit<SearchHit, 'rank' | 'snippet' | 'is_draft' | 'deleted'>): SearchHit => ({ ...h, rank: titleRank(h.title, k), snippet: null, is_draft: false, deleted: false });
  const rows: SearchHit[] = [
    ...(data.builds ?? []).filter((b) => b.name.toLowerCase().includes(k))
      .map((b) => hit({ kind: 'build', id: b.id, title: `Build ${b.name}`, subtitle: `BUILD-${b.name}`, path: `/builds/${b.id}`, build_id: b.id, discipline: null })),
    ...(data.items ?? []).filter((i) => i.title.toLowerCase().includes(k))
      .map((i) => hit({ kind: 'item', id: i.id, title: i.title, subtitle: `ITEM-${i.id}`, path: `/items/${i.id}`, build_id: i.build_id, discipline: i.discipline })),
    ...(data.documents ?? []).filter((d) => !d.deleted_at && d.title.toLowerCase().includes(k))
      .map((d) => hit({ kind: 'document', id: d.id, title: d.title, subtitle: `DOC-${d.id}`, path: `/docs/${d.id}`, build_id: null, discipline: (d as { discipline?: string | null }).discipline ?? null })),
  ];
  // 오프라인 결과에는 문서의 빌드 정보가 없으므로 빌드 필터는 빌드·항목에만 건다.
  const f = { ...filter, build_id: filter.build_id };
  return rows.filter((r) => (!f.kinds?.length || f.kinds.includes(r.kind))
    && (!f.build_id || r.kind === 'document' || r.build_id === f.build_id)
    && (!f.discipline || r.discipline === f.discipline))
    .sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title)).slice(0, 40);
}

// ── 최근 본 항목 (이 PC, 사용자별) ─────────────────────────────
export interface RecentEntry { kind: SearchKind; path: string; title: string; sub: string; at: number }
const RECENT_MAX = 12;
const recentKey = (uid: string) => `pt:recent:${uid}`;

export function getRecent(uid: string | null | undefined): RecentEntry[] {
  if (!uid) return [];
  try {
    const v = JSON.parse(localStorage.getItem(recentKey(uid)) ?? '[]');
    return Array.isArray(v) ? v.filter((e) => e && typeof e.path === 'string' && typeof e.title === 'string').slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

export function pushRecent(uid: string | null | undefined, entry: Omit<RecentEntry, 'at'>, at = Date.now()) {
  if (!uid || !entry.path.startsWith('/') || !entry.title) return;
  const base = entry.path.split(/[?#]/)[0];
  const next = [{ ...entry, title: entry.title.slice(0, 200), at }, ...getRecent(uid).filter((e) => e.path.split(/[?#]/)[0] !== base)].slice(0, RECENT_MAX);
  try { localStorage.setItem(recentKey(uid), JSON.stringify(next)); } catch { /* 저장 공간이 없으면 기록하지 않는다 */ }
}
