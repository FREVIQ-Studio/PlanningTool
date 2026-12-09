// 기획서 라이브러리 트리: 상위·하위 관계 계산과 접힘 상태 기억 (0.5.2)
// 접힘 상태는 이 PC의 localStorage에 둔다. 저장이 막히면 이번 실행 동안만 유지한다.
import type { DocumentRow } from './types';

type TreeDoc = Pick<DocumentRow, 'id' | 'parent_id' | 'sort_order' | 'deleted_at' | 'title'>;

/** 삭제되지 않은 기획서를 상위 id별로 묶고 순서대로 정렬한다. 최상위는 null 키. */
export function childMap<T extends TreeDoc>(docs: readonly T[]): Map<number | null, T[]> {
  const live = new Set(docs.filter((d) => !d.deleted_at).map((d) => d.id));
  const map = new Map<number | null, T[]>();
  for (const d of docs) {
    if (d.deleted_at) continue;
    // 상위가 삭제됐거나 보이지 않으면 최상위로 보여 준다 (목록에서 사라지지 않게)
    const key = d.parent_id !== null && live.has(d.parent_id) ? d.parent_id : null;
    const list = map.get(key);
    if (list) list.push(d); else map.set(key, [d]);
  }
  for (const list of map.values()) list.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  return map;
}

/** 최상위부터 바로 위 상위까지의 경로. 순환이 있어도 멈춘다. */
export function ancestors<T extends TreeDoc>(docs: readonly T[] | Map<number, T>, doc: TreeDoc): T[] {
  const byId = docs instanceof Map ? docs : new Map(docs.map((d) => [d.id, d] as const));
  const out: T[] = [];
  const seen = new Set<number>([doc.id]);
  let pid = doc.parent_id;
  while (pid !== null && !seen.has(pid)) {
    const p = byId.get(pid);
    if (!p) break;
    seen.add(pid);
    out.unshift(p);
    pid = p.parent_id;
  }
  return out;
}

const COLLAPSED_KEY = 'docs-tree-collapsed';

export function loadCollapsed(storage?: Pick<Storage, 'getItem'>): Set<number> {
  try {
    const raw = JSON.parse((storage ?? globalThis.localStorage)?.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((x): x is number => Number.isInteger(x)) : []);
  } catch { return new Set(); }
}

export function saveCollapsed(ids: Set<number>, storage?: Pick<Storage, 'setItem'>): void {
  try { (storage ?? globalThis.localStorage)?.setItem(COLLAPSED_KEY, JSON.stringify([...ids].sort((a, b) => a - b))); } catch { /* 이번 실행 동안만 */ }
}
