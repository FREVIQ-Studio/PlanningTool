// 자동 목차: 그려진 본문의 제목(h1~h3)으로 만든다. 본문 위에 붙어 지금 읽는 절을 보여 주고, 누르면 펼친다.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ListTree } from 'lucide-react';
import './docBody.css';

export interface TocEntry { index: number; depth: number; text: string }
const HEADS = '.doc-body .markdown :is(h1, h2, h3)';
const MIN = 3; // 제목이 이보다 적으면 목차를 두지 않는다

const headings = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(HEADS)];

/** 문서 제목과 같은 첫 제목은 빼고, 가장 큰 제목을 0단계로 맞춘다 */
export function buildToc(root: HTMLElement, title: string): TocEntry[] {
  const all = headings(root).map((el, index) => ({ index, level: Number(el.tagName[1]), text: (el.textContent ?? '').replace(/\s+/g, ' ').trim() }))
    .filter((h) => h.text && !(h.index === 0 && h.text === title.trim()));
  const top = Math.min(...all.map((h) => h.level));
  return all.length < MIN ? [] : all.map(({ index, level, text }) => ({ index, depth: level - top, text }));
}

/** 접힌 블록 안에 있으면 펼친다 */
export function openAncestors(el: Element) {
  for (let p = el.parentElement; p; p = p.parentElement) if (p instanceof HTMLDetailsElement) p.open = true;
}

export function DocToc({ canvas, children, ...rest }: { title: string; contentKey: string | number; canvas?: boolean; children: ReactNode }) {
  return canvas ? <>{children}</> : <TocFrame {...rest}>{children}</TocFrame>;
}

function TocFrame({ title, contentKey, children }: { title: string; contentKey: string | number; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [current, setCurrent] = useState<number | null>(null);
  const [open, setOpen] = useState(false);

  // 안쪽 본문의 effect(HTML 대입)가 먼저 끝난 뒤 읽는다. 요소는 다시 그려질 수 있어 순번만 기억한다.
  useEffect(() => { setToc(root.current ? buildToc(root.current, title) : []); setOpen(false); }, [contentKey, title]);

  useEffect(() => {
    if (!toc.length) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const els = root.current ? headings(root.current) : [];
      let hit: number | null = null;
      for (const t of toc) {
        const r = els[t.index]?.getBoundingClientRect();
        if (r && (r.height || r.width) && r.top < 170) hit = t.index;
      }
      setCurrent(hit ?? toc[0].index);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => { document.removeEventListener('scroll', onScroll, { capture: true }); cancelAnimationFrame(frame); };
  }, [toc]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setOpen(false); };
    const outside = (e: MouseEvent) => { if (!(e.target as Element).closest?.('.doc-toc-bar')) setOpen(false); };
    document.addEventListener('keydown', key);
    document.addEventListener('mousedown', outside);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('mousedown', outside); };
  }, [open]);

  const go = (index: number) => {
    const el = root.current && headings(root.current)[index];
    setOpen(false);
    if (!el) return;
    openAncestors(el);
    el.style.scrollMarginTop = '56px';
    el.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    setCurrent(index);
  };
  const now = toc.find((t) => t.index === current);
  const list = <ul className="doc-toc-list">{toc.map((t) => <li key={t.index} data-depth={t.depth}>
    <button type="button" aria-current={t.index === current ? 'location' : undefined} onClick={() => go(t.index)}>{t.text}</button></li>)}</ul>;

  return <>
    {toc.length > 0 && <div className="doc-toc-bar">
      <button type="button" className="doc-toc-button" aria-expanded={open} title="목차 펼치기" onClick={() => setOpen(!open)}>
        <ListTree size={15} aria-hidden /> 목차 {now && <span>{now.text}</span>}</button>
      {open && <nav className="doc-toc-pop" aria-label="목차">{list}</nav>}
    </div>}
    <div ref={root}>{children}</div>
  </>;
}
