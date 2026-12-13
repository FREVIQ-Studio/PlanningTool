// 섹션·블록 분해와 패치 (docs/DESIGN-ai-cli.md 7.2)
// marked 렉서의 최상위 토큰을 원문 위치에 맞추고, 덮지 않는 원문은 gap 블록으로 보존한다.
import { Lexer } from 'marked';
import { PtError, invalid, usage } from '../core/errors';
import { sha256 } from '../core/ids';

export interface Block {
  id: string;          // <제목 경로>#<경로 안 순번>
  type: string;        // heading, paragraph, list, table, code, gap …
  start: number;
  end: number;
  raw: string;
  hash: string;        // SHA-256 앞 12자
  path: string[];      // 이 블록이 속한 제목 경로
  depth?: number;      // heading이면 수준
  text?: string;       // heading 글자
}

export function decompose(src: string): Block[] {
  if (src.includes('\r')) throw usage('블록 분해 전에 줄바꿈을 LF로 정규화해야 합니다.');
  const tokens = new Lexer({ gfm: true }).lex(src);
  const segs: Array<{ type: string; start: number; end: number; depth?: number; text?: string }> = [];
  let pos = 0;
  for (const t of tokens) {
    const raw = (t as { raw: string }).raw;
    if (!raw) continue;
    const idx = src.indexOf(raw, pos);
    if (idx < 0) throw invalid('본문을 블록으로 나누지 못했습니다(원문 위치 불일치). 전체 push를 쓰세요.');
    if (idx > pos) segs.push({ type: 'gap', start: pos, end: idx });
    const h = t.type === 'heading' ? t as { depth: number; text: string } : null;
    segs.push({ type: t.type, start: idx, end: idx + raw.length, depth: h?.depth, text: h?.text.trim() });
    pos = idx + raw.length;
  }
  if (pos < src.length) segs.push({ type: 'gap', start: pos, end: src.length });
  const stack: Array<{ depth: number; text: string }> = [];
  const counters = new Map<string, number>();
  const out: Block[] = [];
  for (const s of segs) {
    const raw = src.slice(s.start, s.end);
    if (s.type === 'space' || (s.type === 'gap' && !raw.trim())) {
      out.push({ id: '', type: 'space', start: s.start, end: s.end, raw, hash: '', path: stack.map((x) => x.text) });
      continue;
    }
    if (s.type === 'heading') {
      while (stack.length && stack[stack.length - 1].depth >= s.depth!) stack.pop();
      stack.push({ depth: s.depth!, text: s.text! });
    }
    const path = stack.map((x) => x.text);
    const key = path.join('/');
    const n = counters.get(key) ?? 0;
    counters.set(key, n + 1);
    out.push({ id: `${key}#${n}`, type: s.type, start: s.start, end: s.end, raw, hash: sha256(raw).slice(0, 12), path, depth: s.depth, text: s.text });
  }
  if (out.map((b) => b.raw).join('') !== src) throw invalid('블록을 이어 붙인 결과가 원문과 다릅니다. 전체 push를 쓰세요.');
  return out;
}

export const visible = (blocks: Block[]) => blocks.filter((b) => b.type !== 'space');

// 제목 지정: "성공 조건" 또는 경로 "상위/하위". 여럿이면 AMBIGUOUS
export function findHeading(blocks: Block[], ref: string): Block {
  const want = ref.trim().replace(/^#+\s*/, '');
  const heads = blocks.filter((b) => b.type === 'heading');
  let hits = heads.filter((b) => b.path.join('/') === want);
  if (!hits.length) hits = heads.filter((b) => b.text === want || b.path.join('/').endsWith('/' + want));
  if (!hits.length) throw new PtError('NOT_FOUND', `제목 '${ref}'을(를) 찾을 수 없습니다.`, { details: { headings: heads.map((h) => h.path.join('/')) } });
  if (hits.length > 1) throw new PtError('AMBIGUOUS', `제목 '${ref}'이(가) 여러 개입니다. 경로(상위/하위)로 지정하세요.`, { details: { candidates: hits.map((h) => h.path.join('/')) } });
  return hits[0];
}

export function sectionRange(blocks: Block[], head: Block): { start: number; end: number } {
  const i = blocks.indexOf(head);
  let end = blocks[blocks.length - 1]?.end ?? head.end;
  for (let j = i + 1; j < blocks.length; j++) {
    if (blocks[j].type === 'heading' && blocks[j].depth! <= head.depth!) { end = blocks[j].start; break; }
  }
  return { start: head.start, end };
}

export type PatchOp =
  | { op: 'replace'; id: string; body: string; expect_hash?: string }
  | { op: 'insert_before' | 'insert_after'; id: string; body: string; expect_hash?: string }
  | { op: 'delete'; id: string; expect_hash?: string }
  | { op: 'replace_section'; heading: string; body: string; expect_hash?: string };

function block(blocks: Block[], id: string): Block {
  const b = blocks.find((x) => x.id === id);
  if (!b) throw new PtError('NOT_FOUND', `블록 ${id}이(가) 기준 리비전에 없습니다.`, { details: { ids: visible(blocks).map((x) => x.id).slice(0, 200) } });
  return b;
}

const asBlock = (body: string) => (body.endsWith('\n') ? body : body + '\n');

// 모든 연산은 기준 스냅샷 위치로 해석하고, 범위가 겹치면 거부하고, 뒤에서부터 적용한다.
export function applyPatch(src: string, ops: PatchOp[]): string {
  if (!ops.length) throw usage('연산이 없습니다.');
  const blocks = decompose(src);
  const edits: Array<{ start: number; end: number; text: string; label: string }> = [];
  for (const [i, o] of ops.entries()) {
    const label = `#${i} ${o.op}`;
    if (o.op === 'replace_section') {
      const h = findHeading(blocks, o.heading);
      const r = sectionRange(blocks, h);
      if (o.expect_hash && sha256(src.slice(r.start, r.end)).slice(0, 12) !== o.expect_hash) throw new PtError('CONFLICT', `${label}: 섹션 해시가 다릅니다.`, { reason: 'hash_mismatch' });
      let text = asBlock(o.body);
      if (r.end < src.length && !text.endsWith('\n\n')) text += '\n';
      edits.push({ start: r.start, end: r.end, text, label });
      continue;
    }
    const b = block(blocks, o.id);
    if (o.expect_hash && b.hash !== o.expect_hash) {
      throw new PtError('CONFLICT', `${label}: 블록 ${o.id}의 해시가 다릅니다(기대 ${o.expect_hash}, 실제 ${b.hash}).`, { reason: 'hash_mismatch', details: { id: o.id, hash: b.hash } });
    }
    if (o.op === 'replace') edits.push({ start: b.start, end: b.end, text: asBlock(o.body), label });
    else if (o.op === 'delete') edits.push({ start: b.start, end: b.end, text: '', label });
    else if (o.op === 'insert_before') edits.push({ start: b.start, end: b.start, text: asBlock(o.body.replace(/\n+$/, '')) + '\n', label });
    else edits.push({ start: b.end, end: b.end, text: '\n' + asBlock(o.body.replace(/\n+$/, '')), label });
  }
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i - 1], c = sorted[i];
    if (c.start < p.end || (c.start === p.start && p.start === p.end && c.start === c.end)) {
      throw usage(`연산 범위가 겹칩니다: ${p.label}, ${c.label}`);
    }
  }
  let out = src;
  for (const e of sorted.reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out.replace(/\n{3,}/g, (m, off: number) => (isInsideFence(out, off) ? m : '\n\n'));
}

function isInsideFence(s: string, off: number): boolean {
  const before = s.slice(0, off);
  return ((before.match(/^(```|~~~)/gm) ?? []).length % 2) === 1;
}

// 앱 블록 편집기가 다시 직렬화할 때 바뀔 수 있는 문법 경고 (7.2)
export function lint(src: string): string[] {
  const w: string[] = [];
  if (/^\s*<(?!(?:br|details|summary)\b)[a-z][^>]*>/im.test(src)) w.push('HTML 블록은 앱 블록 편집기가 저장할 때 바뀔 수 있습니다.');
  if (/^\[[^\]]+\]:\s*\S+/m.test(src)) w.push('참조 링크 정의는 앱 블록 편집기가 인라인 링크로 바꿀 수 있습니다.');
  if (/^ {4,}\S/m.test(src) && !/^(```|~~~)/m.test(src)) w.push('들여쓰기 코드 블록은 펜스(```) 코드 블록으로 바뀔 수 있습니다.');
  if (/^(\* \* \*|_{3,})\s*$/m.test(src)) w.push('구분선 표기(* * *, ___)는 ---로 바뀔 수 있습니다.');
  if (/\[\^[^\]]+\]/.test(src)) w.push('각주는 앱이 지원하지 않습니다.');
  if (/^\s*[-*+] \[[ xX]\]/m.test(src)) w.push('체크 목록은 앱에서 일반 목록으로 보일 수 있습니다.');
  return w;
}
