// 현재 빌드 오프라인 미리 받기 (v0.4.0)
// 진행 중·예정 빌드의 항목과 그 항목이 고정한 확정본·기획서를 미리 받아 둔다.
// 받은 결과는 조회 함수(withOffline)가 기존 암호화 오프라인 캐시(사용자당 20MB·400개·14일)에 저장한다.
import type { QueryClient } from '@tanstack/react-query';
import { fetchDocument, fetchItem, fetchOpenItems, fetchRevision } from './queries';
import type { BuildItem } from './types';

export const PREFETCH_MAX_REVISIONS = 120;
export const PREFETCH_INTERVAL_MS = 12 * 3600 * 1000;

export interface PrefetchPlan { items: number[]; documents: number[]; revisions: number[] }

// 받을 대상: 진행 중·예정 빌드의 항목, 그 항목의 고정 리비전·기획서. 리비전 수는 상한까지(최근 항목 우선).
export function planPrefetch(items: BuildItem[], max = PREFETCH_MAX_REVISIONS): PrefetchPlan {
  const current = items.filter((i) => i.build_id !== null && (i.build_status === 'active' || i.build_status === 'planned'))
    .sort((a, b) => (a.build_status === b.build_status ? 0 : a.build_status === 'active' ? -1 : 1) || b.id - a.id);
  const revisions: number[] = [];
  const documents: number[] = [];
  for (const i of current) {
    if (i.pinned_revision_id && !revisions.includes(i.pinned_revision_id) && revisions.length < max) revisions.push(i.pinned_revision_id);
    if (i.document_id && !documents.includes(i.document_id) && documents.length < max) documents.push(i.document_id);
  }
  return { items: current.map((i) => i.id).slice(0, max), documents, revisions };
}

async function pool<T>(list: T[], size: number, fn: (v: T) => Promise<unknown>, onDone?: () => void) {
  let next = 0;
  const work = async () => {
    while (next < list.length) {
      const v = list[next++];
      await fn(v).catch(() => {});
      onDone?.();
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, work));
}

export async function prefetchCurrentBuilds(qc: QueryClient, onProgress?: (done: number, total: number) => void): Promise<PrefetchPlan> {
  const items = await qc.fetchQuery({ queryKey: ['items'], queryFn: fetchOpenItems, staleTime: 30_000 });
  const plan = planPrefetch(items);
  const total = plan.items.length + plan.documents.length + plan.revisions.length;
  let done = 0;
  const tick = () => onProgress?.(++done, total);
  await pool(plan.revisions, 4, (id) => qc.prefetchQuery({ queryKey: ['revision', id], queryFn: () => fetchRevision(id), staleTime: Infinity }), tick);
  await pool(plan.documents, 4, (id) => qc.prefetchQuery({ queryKey: ['documents', id], queryFn: () => fetchDocument(id) }), tick);
  await pool(plan.items, 4, (id) => qc.prefetchQuery({ queryKey: ['items', id], queryFn: () => fetchItem(id) }), tick);
  return plan;
}

const stampKey = (uid: string) => `pt:offline-prefetch:${uid}`;
export function lastPrefetch(uid: string): number {
  try { return Number(localStorage.getItem(stampKey(uid))) || 0; } catch { return 0; }
}
export function markPrefetch(uid: string, at = Date.now()) {
  try { localStorage.setItem(stampKey(uid), String(at)); } catch { /* 이 창에서만 */ }
}
export function prefetchDue(uid: string, now = Date.now()) {
  return now - lastPrefetch(uid) >= PREFETCH_INTERVAL_MS;
}
