import { describe, expect, it } from 'vitest';
import { ancestors, canReparent, childMap, descendantSet, loadCollapsed, planDocDrop, resolveDropIntent, saveCollapsed } from './docTree';

const doc = (id: number, parent_id: number | null, sort_order = 0, deleted_at: string | null = null) => ({ id, parent_id, sort_order, deleted_at, title: `D${id}` });

describe('docTree', () => {
  it('상위별로 묶고 순서대로 정렬한다', () => {
    const m = childMap([doc(3, null, 2), doc(1, null, 1), doc(2, 1, 0), doc(4, 1, 0)]);
    expect(m.get(null)!.map((d) => d.id)).toEqual([1, 3]);
    expect(m.get(1)!.map((d) => d.id)).toEqual([2, 4]);
  });
  it('삭제된 기획서는 빼고, 상위가 삭제된 하위는 최상위로 보인다', () => {
    const m = childMap([doc(1, null, 0, '2026-01-01'), doc(2, 1)]);
    expect(m.get(null)!.map((d) => d.id)).toEqual([2]);
    expect(m.has(1)).toBe(false);
  });
  it('경로는 최상위부터 바로 위 상위까지다', () => {
    const all = [doc(1, null), doc(2, 1), doc(3, 2)];
    expect(ancestors(all, all[2]).map((d) => d.id)).toEqual([1, 2]);
    expect(ancestors(all, all[0])).toEqual([]);
  });
  it('순환이 있어도 멈춘다', () => {
    const all = [doc(1, 2), doc(2, 1)];
    expect(ancestors(all, all[0]).map((d) => d.id)).toEqual([2]);
  });
  it('접힘 상태를 저장하고 읽는다', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    saveCollapsed(new Set([5, 2]), s);
    expect([...loadCollapsed(s)]).toEqual([2, 5]);
    expect(loadCollapsed({ getItem: () => 'not json' }).size).toBe(0);
  });

  it('하위 집합과 이동 가능 여부: 자기 자신·하위·삭제 대상·같은 상위는 막는다', () => {
    const all = [doc(1, null, 0), doc(2, 1, 0), doc(3, 2, 0), doc(4, null, 1), doc(5, null, 2, '2026-01-01')];
    expect([...descendantSet(all, 1)].sort((a, b) => a - b)).toEqual([2, 3]);
    expect(canReparent(all, 1, 1)).toBe(false); // 자기 자신
    expect(canReparent(all, 1, 2)).toBe(false); // 바로 아래 하위
    expect(canReparent(all, 1, 3)).toBe(false); // 손자 하위
    expect(canReparent(all, 1, 5)).toBe(false); // 삭제된 대상
    expect(canReparent(all, 2, 1)).toBe(false); // 이미 같은 상위
    expect(canReparent(all, 1, null)).toBe(false); // 이미 최상위
    expect(canReparent(all, 4, 1)).toBe(true); // 최상위 -> 다른 상위 폴더
    expect(canReparent(all, 3, 1)).toBe(true); // 손자 -> 조상 폴더로 올리기
    expect(canReparent(all, 2, null)).toBe(true); // 하위 -> 최상위(루트)로 빼기
  });

  it('드롭 영역 비율을 before/into/after로 나눈다', () => {
    expect(resolveDropIntent(0.1)).toBe('before');
    expect(resolveDropIntent(0.25)).toBe('into');
    expect(resolveDropIntent(0.5)).toBe('into');
    expect(resolveDropIntent(0.75)).toBe('into');
    expect(resolveDropIntent(0.9)).toBe('after');
  });

  it('문서 드롭 계획: 폴더 안 이동, 루트 이동, 형제 순서 변경, 다른 상위 옆으로 이동', () => {
    const all = [doc(1, null, 0), doc(2, 1, 0), doc(3, 1, 1), doc(4, null, 1), doc(5, null, 2)];
    expect(planDocDrop(all, 4, 1, 'into')).toEqual({ kind: 'reparent', docId: 4, targetParentId: 1 });
    expect(planDocDrop(all, 2, null, 'into')).toEqual({ kind: 'reparent', docId: 2, targetParentId: null });
    expect(planDocDrop(all, 1, 2, 'into')).toEqual({ kind: 'noop' });
    expect(planDocDrop(all, 1, 1, 'into')).toEqual({ kind: 'noop' });
    // 최상위 형제 순서 변경
    expect(planDocDrop(all, 5, 1, 'before')).toEqual({
      kind: 'place', docId: 5, targetParentId: null, parentChanged: false, orderIds: [5, 1, 4],
    });
    // 같은 자리에 놓으면 noop
    expect(planDocDrop(all, 4, 1, 'after')).toEqual({ kind: 'noop' });
    // 하위 문서를 상위 문서 앞으로 끌어 루트로 올리기
    expect(planDocDrop(all, 2, 4, 'before')).toEqual({
      kind: 'place', docId: 2, targetParentId: null, parentChanged: true, orderIds: [1, 2, 4, 5],
    });
    // 하위 형제끼리 순서 변경
    expect(planDocDrop(all, 3, 2, 'before')).toEqual({
      kind: 'place', docId: 3, targetParentId: 1, parentChanged: false, orderIds: [3, 2],
    });
  });
});
