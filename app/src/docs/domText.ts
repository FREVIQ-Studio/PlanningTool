// 그려진 본문에서 글자를 모으고, 글자 위치와 DOM 범위를 서로 바꾼다. DOM은 바꾸지 않는다.
const ROOT = '.doc-body .markdown';
const SKIP = 'button, .v054-del, .v054-del-row, .pt-callout-title'; // 원문에 없는 글자
const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, summary, blockquote, details, div';

export interface DomText { text: string; parts: Array<{ node: Text; start: number }> }

export const bodyRoot = (host: HTMLElement | null) => host?.querySelector<HTMLElement>(ROOT) ?? null;

export function collectText(root: HTMLElement): DomText {
  const walk = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: DomText = { text: '', parts: [] };
  let block: Element | null = null;
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const el = n.parentElement;
    if (!n.data || el?.closest(SKIP)) continue;
    const b = el?.closest(BLOCK) ?? null;
    if (out.parts.length && b !== block) out.text += '\n';
    block = b;
    out.parts.push({ node: n, start: out.text.length });
    out.text += n.data;
  }
  return out;
}

export function toRange(t: DomText, start: number, end: number): Range | null {
  const first = t.parts.find((p) => start < p.start + p.node.length);
  const last = [...t.parts].reverse().find((p) => end > p.start);
  if (!first || !last || !first.node.isConnected || !last.node.isConnected) return null;
  const r = first.node.ownerDocument.createRange();
  r.setStart(first.node, Math.max(0, start - first.start));
  r.setEnd(last.node, Math.min(last.node.length, end - last.start));
  return r;
}

/** 고른 범위 → 글자 위치. 건너뛰는 글자에서 시작·끝나도 안쪽 글자로 맞춘다 */
export function fromRange(t: DomText, range: Range): { start: number; end: number } | null {
  const hit = t.parts.filter((p) => range.intersectsNode(p.node));
  const first = hit[0], last = hit[hit.length - 1];
  if (!first) return null;
  const start = first.start + (range.startContainer === first.node ? range.startOffset : 0);
  const end = last.start + (range.endContainer === last.node ? range.endOffset : last.node.length);
  return end > start ? { start, end } : null;
}
