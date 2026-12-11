// 가상 스크롤 목록 (설계 7.7, 9.1). 보이는 줄과 앞뒤 몇 줄만 그린다. 줄 높이는 그려 본 뒤 잰다.
// - 위쪽에 줄이 더해지면(과거 읽기) 보고 있던 줄이 제자리에 있도록 스크롤을 맞춘다.
// - 맨 아래에 붙어 있으면 새 줄이 와도 맨 아래를 유지한다.
// - scrollToKey: 그 줄로 이동(메시지 링크, 안 읽은 위치)
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export interface VirtualListProps<T> {
  items: T[];
  itemKey: (item: T) => string;
  render: (item: T, index: number) => ReactNode;
  estimate?: number;
  overscan?: number;
  onNearTop?: () => void;
  onNearBottom?: () => void;
  /** 바뀌면 그 줄로 이동한다 */
  scrollToKey?: string | null;
  /** 처음 그릴 때 맨 아래에서 시작한다 */
  startAtBottom?: boolean;
  onAtBottomChange?: (atBottom: boolean) => void;
  className?: string;
  label?: string;
}

const BOTTOM_SLACK = 24;

export function offsetsOf(keys: string[], heights: Map<string, number>, estimate: number): number[] {
  const out = new Array<number>(keys.length + 1);
  out[0] = 0;
  for (let i = 0; i < keys.length; i++) out[i + 1] = out[i] + (heights.get(keys[i]) ?? estimate);
  return out;
}

/** offsets에서 y가 들어 있는 줄 번호(이진 탐색) */
export function indexAt(offsets: number[], y: number): number {
  let lo = 0;
  let hi = offsets.length - 2;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function VirtualList<T>(p: VirtualListProps<T>) {
  const { items, itemKey, render, estimate = 72, overscan = 6 } = p;
  const box = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [, setTick] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const atBottom = useRef(!!p.startAtBottom);
  const anchor = useRef<{ key: string; delta: number } | null>(null);
  const keys = useMemo(() => items.map(itemKey), [items, itemKey]);
  const offsets = offsetsOf(keys, heights.current, estimate);
  const total = offsets[offsets.length - 1];

  // 바뀌기 전에 기준 줄을 기억해 둔다(위에 줄이 더해져도 제자리)
  const rememberAnchor = useCallback(() => {
    const el = box.current;
    if (!el || !keys.length) return;
    const i = indexAt(offsets, el.scrollTop);
    anchor.current = { key: keys[i], delta: el.scrollTop - offsets[i] };
  }, [keys, offsets]);

  // 줄 높이: 그릴 때 한 번 재고, 이미지가 늦게 뜨는 등 높이가 바뀌면 ResizeObserver로 다시 잰다
  const ro = useRef<ResizeObserver | null>(null);
  if (!ro.current && typeof ResizeObserver !== 'undefined') {
    ro.current = new ResizeObserver((entries) => {
      let changed = false;
      for (const e of entries) {
        const key = (e.target as HTMLElement).dataset.key;
        const h = (e.target as HTMLElement).getBoundingClientRect().height;
        if (key && h > 0 && heights.current.get(key) !== h) { heights.current.set(key, h); changed = true; }
      }
      if (changed) setTick((t) => t + 1);
    });
  }
  useEffect(() => () => ro.current?.disconnect(), []);
  // 줄마다 같은 ref 함수를 써서 그릴 때마다 관찰을 다시 걸지 않게 한다
  const refFns = useRef(new Map<string, (node: HTMLDivElement | null) => (() => void) | undefined>());
  const measure = useCallback((key: string) => {
    const hit = refFns.current.get(key);
    if (hit) return hit;
    const fn = (node: HTMLDivElement | null) => {
    if (!node) return;
    const h = node.getBoundingClientRect().height;
    if (h > 0 && heights.current.get(key) !== h) {
      heights.current.set(key, h);
      setTick((t) => t + 1);
    }
    const obs = ro.current;
    obs?.observe(node);
    return () => { obs?.unobserve(node); refFns.current.delete(key); };
    };
    refFns.current.set(key, fn);
    return fn;
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    } else if (anchor.current) {
      const i = keys.indexOf(anchor.current.key);
      if (i >= 0) el.scrollTop = offsets[i] + anchor.current.delta;
    }
    setScrollTop(el.scrollTop);
  });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setViewH(el.clientHeight || 600);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!p.scrollToKey || !box.current) return;
    const i = keys.indexOf(p.scrollToKey);
    if (i < 0) return;
    atBottom.current = false;
    box.current.scrollTop = Math.max(0, offsets[i] - box.current.clientHeight / 3);
    rememberAnchor();
    // 키가 바뀔 때만 이동한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.scrollToKey, keys.length > 0]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK;
    if (bottom !== atBottom.current) {
      atBottom.current = bottom;
      p.onAtBottomChange?.(bottom);
    }
    rememberAnchor();
    if (el.scrollTop < 200) p.onNearTop?.();
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) p.onNearBottom?.();
  };

  const start = Math.max(0, indexAt(offsets, scrollTop) - overscan);
  const end = Math.min(keys.length, indexAt(offsets, scrollTop + viewH) + 1 + overscan);

  return <div ref={box} className={`chat-vlist ${p.className ?? ''}`} onScroll={onScroll} role="log" aria-label={p.label} aria-live="polite">
    <div style={{ height: total, position: 'relative' }}>
      <div style={{ transform: `translateY(${offsets[start]}px)` }}>
        {items.slice(start, end).map((item, n) => {
          const key = keys[start + n];
          return <div key={key} ref={measure(key)} data-key={key}>{render(item, start + n)}</div>;
        })}
      </div>
    </div>
  </div>;
}
