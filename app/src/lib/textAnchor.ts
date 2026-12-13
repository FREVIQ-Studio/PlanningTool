// 구절 댓글의 위치. 본문을 그린 글자에서 찾으며 DOM을 모른다(앱과 pt CLI가 함께 쓴다).
// 앱과 CLI가 만든 글자는 빈칸·줄바꿈이 다를 수 있어 빈칸을 뺀 글자로 비교한다.
export interface TextAnchor { type: 'text'; quote: string; prefix?: string; suffix?: string; nth?: number }

export const QUOTE_MAX = 1000; // 서버 검사(app.is_text_anchor)와 같다
const CONTEXT = 32;

export function asTextAnchor(v: unknown): TextAnchor | null {
  const a = v as Partial<TextAnchor> | null;
  if (!a || typeof a !== 'object' || a.type !== 'text' || typeof a.quote !== 'string' || !a.quote.trim()) return null;
  return {
    type: 'text', quote: a.quote, prefix: typeof a.prefix === 'string' ? a.prefix : '',
    suffix: typeof a.suffix === 'string' ? a.suffix : '', nth: typeof a.nth === 'number' ? a.nth : 0,
  };
}

/** 빈칸을 뺀 글자와, 각 글자가 원문에서 있던 자리 */
function squash(text: string): { s: string; at: number[] } {
  let s = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i])) { s += text[i]; at.push(i); }
  return { s, at };
}

function occurrences(s: string, q: string): number[] {
  const out: number[] = [];
  for (let i = q ? s.indexOf(q) : -1; i >= 0; i = s.indexOf(q, i + 1)) out.push(i);
  return out;
}

function sameTail(a: string, b: string) { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n; }
function sameHead(a: string, b: string) { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; }

/** 고른 범위를 저장할 위치로 바꾼다. 글자가 없거나 너무 길면 null */
export function makeAnchor(text: string, start: number, end: number): TextAnchor | null {
  const quote = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (!quote || quote.length > QUOTE_MAX) return null;
  const { s, at } = squash(text);
  const from = at.findIndex((i) => i >= start);
  const len = squash(quote).s.length;
  return {
    type: 'text', quote, prefix: s.slice(Math.max(0, from - CONTEXT), from), suffix: s.slice(from + len, from + len + CONTEXT),
    nth: Math.max(0, occurrences(s, s.slice(from, from + len)).indexOf(from)),
  };
}

/** 글자에서 구절을 찾는다. 같은 구절이 여럿이면 앞뒤 글자가 가장 닮은 곳, 그다음 순번이 가까운 곳 */
export function findAnchor(text: string, a: TextAnchor): { start: number; end: number } | null {
  const { s, at } = squash(text);
  const q = squash(a.quote).s;
  const prefix = squash(a.prefix ?? '').s, suffix = squash(a.suffix ?? '').s;
  let best: { i: number; score: number; far: number } | null = null;
  occurrences(s, q).forEach((i, k) => {
    const score = sameTail(s.slice(Math.max(0, i - CONTEXT), i), prefix) + sameHead(s.slice(i + q.length, i + q.length + CONTEXT), suffix);
    const far = Math.abs(k - (a.nth ?? 0));
    if (!best || score > best.score || (score === best.score && far < best.far)) best = { i, score, far };
  });
  const hit = best as { i: number } | null;
  return hit && { start: at[hit.i], end: at[hit.i + q.length - 1] + 1 };
}

/** 같은 구절이 나오는 자리들(CLI --occurrence) */
export function findQuote(text: string, quote: string): Array<{ start: number; end: number }> {
  const { s, at } = squash(text);
  const q = squash(quote).s;
  return occurrences(s, q).map((i) => ({ start: at[i], end: at[i + q.length - 1] + 1 }));
}
