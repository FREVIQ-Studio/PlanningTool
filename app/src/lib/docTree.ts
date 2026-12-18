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

/** docId의 모든 하위 기획서 id 집합(손자까지). 순환이 있어도 멈춘다. */
export function descendantSet<T extends TreeDoc>(docs: readonly T[], rootId: number): Set<number> {
  const map = childMap(docs);
  const out = new Set<number>();
  const stack = [rootId];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const c of map.get(cur) ?? []) {
      if (c.id === rootId || out.has(c.id)) continue;
      out.add(c.id);
      stack.push(c.id);
    }
  }
  return out;
}

/** sourceId를 targetParentId(최상위는 null) 아래로 옮길 수 있는지 검사한다. */
export function canReparent<T extends TreeDoc>(docs: readonly T[], sourceId: number, targetParentId: number | null): boolean {
  const byId = new Map(docs.map((d) => [d.id, d] as const));
  const source = byId.get(sourceId);
  if (!source || source.deleted_at) return false;
  if (source.parent_id === targetParentId) return false;
  if (targetParentId === null) return true;
  if (targetParentId === sourceId) return false;
  const target = byId.get(targetParentId);
  if (!target || target.deleted_at) return false;
  return !descendantSet(docs, sourceId).has(targetParentId);
}

export type DocDropMode = 'before' | 'into' | 'after';

/** 행 안에서 포인터 세로 비율(0~1)을 드롭 동작으로 바꾼다. 가운데 50%는 폴더 안에 넣기. */
export function resolveDropIntent(relY: number): DocDropMode {
  if (relY < 0.25) return 'before';
  if (relY > 0.75) return 'after';
  return 'into';
}

export type DocDropPlan =
  | { kind: 'noop' }
  | { kind: 'reparent'; docId: number; targetParentId: number | null }
  | { kind: 'place'; docId: number; targetParentId: number | null; parentChanged: boolean; orderIds: number[] };

/** 문서 드래그 앤 드롭 결과를 계산한다. targetId가 null이면 최상위(루트)로 이동한다. */
export function planDocDrop<T extends TreeDoc>(
  docs: readonly T[],
  sourceId: number,
  targetId: number | null,
  mode: DocDropMode,
): DocDropPlan {
  const byId = new Map(docs.map((d) => [d.id, d] as const));
  const source = byId.get(sourceId);
  if (!source || source.deleted_at) return { kind: 'noop' };

  if (targetId === null) {
    return canReparent(docs, sourceId, null) ? { kind: 'reparent', docId: sourceId, targetParentId: null } : { kind: 'noop' };
  }
  if (sourceId === targetId) return { kind: 'noop' };

  const target = byId.get(targetId);
  if (!target || target.deleted_at) return { kind: 'noop' };

  if (mode === 'into') {
    return canReparent(docs, sourceId, targetId) ? { kind: 'reparent', docId: sourceId, targetParentId: targetId } : { kind: 'noop' };
  }

  const targetParentLive = target.parent_id !== null && (() => {
    const p = byId.get(target.parent_id);
    return !!p && !p.deleted_at;
  })();
  const destParentId = targetParentLive ? target.parent_id : null;

  // 상위가 삭제돼 최상위에 임시 표시 중인 항목 옆에 놓으면 최상위 이동만 수행한다.
  if (target.parent_id !== destParentId) {
    return canReparent(docs, sourceId, destParentId) ? { kind: 'reparent', docId: sourceId, targetParentId: destParentId } : { kind: 'noop' };
  }

  const parentChanged = source.parent_id !== destParentId;
  if (parentChanged && !canReparent(docs, sourceId, destParentId)) return { kind: 'noop' };

  const siblings = docs
    .filter((d) => !d.deleted_at && d.parent_id === destParentId)
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
    .map((d) => d.id);
  const withoutSource = siblings.filter((id) => id !== sourceId);
  const targetIdx = withoutSource.indexOf(targetId);
  if (targetIdx < 0) return { kind: 'noop' };

  const insertAt = mode === 'before' ? targetIdx : targetIdx + 1;
  const orderIds = [...withoutSource.slice(0, insertAt), sourceId, ...withoutSource.slice(insertAt)];
  if (!parentChanged && orderIds.length === siblings.length && orderIds.every((id, i) => id === siblings[i])) {
    return { kind: 'noop' };
  }
  return { kind: 'place', docId: sourceId, targetParentId: destParentId, parentChanged, orderIds };
}
