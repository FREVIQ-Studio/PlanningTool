// 줄 단위 3방향 병합 (docs/DESIGN-ai-cli.md 7.1)
import { diffArrays } from 'diff';

interface Hunk { start: number; end: number; lines: string[] }   // 기준 [start, end)을 lines로 바꿈

function hunks(base: string[], other: string[]): Hunk[] {
  const out: Hunk[] = [];
  let bi = 0;
  let cur: Hunk | null = null;
  for (const part of diffArrays(base, other)) {
    const n = part.value.length;
    if (!part.added && !part.removed) {
      if (cur) { out.push(cur); cur = null; }
      bi += n;
    } else {
      cur ??= { start: bi, end: bi, lines: [] };
      if (part.removed) { bi += n; cur.end = bi; }
      else cur.lines.push(...part.value);
    }
  }
  if (cur) out.push(cur);
  return out;
}

const NL = String.fromCharCode(10);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export interface MergeResult { text: string; conflicts: number }

// 두 변경이 같은 기준 영역을 건드리는가. 같은 위치 삽입끼리, 다른 쪽 범위 안 삽입도 충돌로 본다.
function clash(x: { start: number; end: number }, y: { start: number; end: number }): boolean {
  const xi = x.start === x.end, yi = y.start === y.end;
  if (xi && yi) return x.start === y.start;
  if (xi) return x.start > y.start && x.start < y.end;
  if (yi) return y.start > x.start && y.start < x.end;
  return x.start < y.end && y.start < x.end;
}

const before = (x: Hunk, y: Hunk) => x.start < y.start || (x.start === y.start && x.start === x.end);

export function merge3(baseText: string, localText: string, serverText: string, labels = { local: '내 파일', server: '서버 최신' }): MergeResult {
  const lines = (s: string) => s.split(NL);
  const base = lines(baseText), local = lines(localText), server = lines(serverText);
  const A = hunks(base, local), B = hunks(base, server);
  const out: string[] = [];
  let pos = 0, i = 0, j = 0, conflicts = 0;
  while (i < A.length || j < B.length) {
    const a = A[i], b = B[j];
    if (a && (!b || (!clash(a, b) && before(a, b)))) { out.push(...base.slice(pos, a.start), ...a.lines); pos = a.end; i++; continue; }
    if (b && (!a || !clash(a, b))) { out.push(...base.slice(pos, b.start), ...b.lines); pos = b.end; j++; continue; }
    // 충돌 무리: 범위가 맞닿아 겹치는 변경을 모두 모은다
    const span = { start: Math.min(a!.start, b!.start), end: Math.max(a!.end, b!.end) };
    const ga: Hunk[] = [a!], gb: Hunk[] = [b!];
    i++; j++;
    for (let grew = true; grew;) {
      grew = false;
      while (i < A.length && clash(A[i], span)) { ga.push(A[i]); span.end = Math.max(span.end, A[i].end); i++; grew = true; }
      while (j < B.length && clash(B[j], span)) { gb.push(B[j]); span.end = Math.max(span.end, B[j].end); j++; grew = true; }
    }
    const apply = (g: Hunk[]) => {
      const r: string[] = [];
      let p = span.start;
      for (const h of g) { r.push(...base.slice(p, h.start), ...h.lines); p = h.end; }
      r.push(...base.slice(p, span.end));
      return r;
    };
    const la = apply(ga), lb = apply(gb);
    out.push(...base.slice(pos, span.start));
    if (same(la, lb)) out.push(...la);
    else {
      conflicts++;
      out.push(`<<<<<<< ${labels.local}`, ...la, '||||||| 기준', ...base.slice(span.start, span.end), '=======', ...lb, `>>>>>>> ${labels.server}`);
    }
    pos = span.end;
  }
  out.push(...base.slice(pos));
  return { text: out.join(NL), conflicts };
}
