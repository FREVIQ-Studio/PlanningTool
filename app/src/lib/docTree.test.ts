import { describe, expect, it } from 'vitest';
import { ancestors, childMap, loadCollapsed, saveCollapsed } from './docTree';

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
});
