import { diffChars } from 'diff';
import { decodeBook, validated, newChapter, newScene, type Book } from '../../scenario/model';

export type Operation = {
  op: string;
  before?: string;
  after?: string;
  chapter?: number;
  scene?: number;
  to?: number;
  title?: string;
};
export type Edit = {
  id: number;
  ops?: Operation[];
  removeReferences?: boolean;
  before?: string;
  after?: string;
};
export type Draft = { title: string; content: string };
export type Delta = { before: string; after: string; label: string };
export class InvalidEdit extends Error {}
const bad = (message: string): never => {
  throw new InvalidEdit(message);
};
const arg = (s: unknown, empty = false): string =>
  typeof s === 'string' && (empty || !!s.trim()) && !s.includes('\0')
    ? s
    : bad('빈 값이나 잘못된 문구가 있습니다.');
const duplicate = '원문에서 한 곳만 찾을 수 있도록 앞뒤 문구를 포함해 주세요.';
function index(n: unknown, length: number) {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > length)
    return bad('회차·장면 번호와 순서를 다시 확인하세요.');
  return n - 1;
}
function section(body: string, heading: string) {
  let fence = '',
    start = -1,
    level = 0,
    end = body.length;
  for (const match of body.matchAll(/^.*$/gm)) {
    const line = match[0];
    const block = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (block) {
      if (!fence) fence = block;
      else if (block.startsWith(fence) && line.trim() === block) fence = '';
      continue;
    }
    const h = !fence && /^ {0,3}(#{1,6})\s+(.+)$/.exec(line);
    if (!h) continue;
    if (start >= 0 && end === body.length && h[1].length <= level) end = match.index!;
    if (line.trim() === heading.trim() || h[2].trim() === heading.trim()) {
      if (start >= 0) bad(duplicate);
      start = match.index! + line.length;
      level = h[1].length;
    }
  }
  if (start < 0) bad('절 제목을 정확히 지정하세요.');
  return [start, end];
}
function prose(body: string, o: Operation) {
  const after = o.op === 'delete' ? '' : arg(o.after);
  if (o.op === 'append')
    return { offset: body.length, body: body + (body && !body.endsWith('\n') ? '\n\n' : '') + after };
  if (o.op === 'body') return { offset: 0, body: after };
  const before = arg(o.before);
  if (o.op === 'section') {
    const [a, b] = section(body, before);
    return {
      offset: a,
      body: body.slice(0, a) + '\n\n' + after.trim() + (b < body.length ? '\n\n' : '') + body.slice(b),
    };
  }
  const pos = body.indexOf(before);
  if (pos < 0) bad('원문에 없는 문구입니다. 원문 그대로 지정하세요.');
  if (o.op === 'replaceAll') {
    if (after.length * (body.split(before).length - 1) > 1048576) bad('수정량이 너무 큽니다.');
    return { offset: pos, body: body.replaceAll(before, () => after) };
  }
  if (pos !== body.lastIndexOf(before)) bad(duplicate);
  const start = o.op === 'insertAfter' ? pos + before.length : pos;
  const end = o.op === 'insertBefore' ? pos : pos + before.length;
  if (!['insertAfter', 'insertBefore', 'replace', 'delete'].includes(o.op))
    bad('지원하지 않는 수정 방식입니다.');
  return { offset: start, body: body.slice(0, start) + after + body.slice(end) };
}
function structure(book: Book, o: Operation) {
  if (o.op === 'bookMemo') {
    book.memo = arg(o.after, true);
    return;
  }
  if (o.op === 'addChapter') {
    const c = newChapter(book.chapters.length + 1);
    if (o.title) c.title = arg(o.title);
    if (o.after) c.scenes[0].body = arg(o.after);
    book.chapters.push(c);
    return c.scenes[0].id;
  }
  const ci = index(o.chapter, book.chapters.length);
  const chapter = book.chapters[ci];
  const scenes = chapter.scenes;
  if (o.op === 'chapterTitle') chapter.title = arg(o.after);
  else if (o.op === 'chapterMemo') chapter.memo = arg(o.after, true);
  else if (o.op === 'moveChapter') {
    const to = index(o.to, book.chapters.length);
    book.chapters.splice(ci, 1);
    book.chapters.splice(to, 0, chapter);
  } else if (o.op === 'deleteChapter') {
    if (book.chapters.length === 1) bad('마지막 회차는 지울 수 없습니다.');
    book.chapters.splice(ci, 1);
    return book.chapters[0].scenes[0].id;
  } else if (o.op === 'addScene') {
    const s = newScene(scenes.length + 1);
    if (o.title) s.title = arg(o.title);
    if (o.after) s.body = arg(o.after);
    scenes.push(s);
    return s.id;
  } else {
    const i = index(o.scene, scenes.length);
    const s = scenes[i];
    if (o.op === 'sceneTitle') s.title = arg(o.after);
    else if (o.op === 'sceneMemo') s.memo = arg(o.after, true);
    else if (o.op === 'moveScene') {
      const to = index(o.to, scenes.length);
      scenes.splice(i, 1);
      scenes.splice(to, 0, s);
    } else if (o.op === 'deleteScene') {
      if (scenes.length === 1) bad('회차의 마지막 장면은 지울 수 없습니다.');
      scenes.splice(i, 1);
      return scenes[0].id;
    } else s.body = prose(s.body, o).body;
    return s.id;
  }
  return scenes[0].id;
}
function refs(text: string) {
  return (
    text.match(
      /!\[[^\]\n]*\]\([^)]+\)|\[\[[^\]\n]+\]\]|\b(?:DOC|ITEM|ISSUE|BUILD|MSG)-[\w.@-]+|att:[\w./-]+|\]\([^)]+\)|<img\b[^>]*>/gi,
    ) ?? []
  );
}
export function lostReferences(old: string, next: string) {
  const counts = new Map<string, number>();
  for (const ref of refs(next)) counts.set(ref, (counts.get(ref) ?? 0) + 1);
  return refs(old).some((ref) => {
    const n = counts.get(ref) ?? 0;
    counts.set(ref, n - 1);
    return !n;
  });
}
export function applyBatch(base: Draft, edit: Edit) {
  let { title, content } = base;
  const book = decodeBook(content);
  if (!book && content.includes('<!-- folio-manuscript')) bad('원고 구조를 확인할 수 없습니다.');
  let scene: string | undefined,
    offset = 0;
  const changes: Delta[] = [];
  const ops: Operation[] = edit.ops ?? [{ op: 'replace', before: edit.before, after: edit.after }];
  if (!Array.isArray(ops) || !ops.length || ops.length > 100) bad('작업은 한 번에 1~100개만 가능합니다.');
  const removed: string[] = [];
  for (const o of ops) {
    if (!o || typeof o.op !== 'string') bad('작업 형식을 확인하세요.');
    const name = o.op === 'title';
    const before = name ? title : book ? describe(book, o) : content;
    if (name) title = arg(o.after).trim();
    else if (book) {
      if (o.op === 'deleteChapter' || o.op === 'deleteScene') {
        const chapter = book.chapters[index(o.chapter, book.chapters.length)];
        const which =
          o.op === 'deleteScene' ? chapter.scenes[index(o.scene, chapter.scenes.length)].title : undefined;
        removed.push(
          o.chapter +
            '화 ' +
            chapter.title +
            (which !== undefined ? ' · 장면 ' + o.scene + ' ' + which : ' 전체'),
        );
      }
      scene = structure(book, o) ?? scene;
    } else {
      if (o.op === 'body' || o.scene !== undefined || o.chapter !== undefined)
        bad('일반 기획서에는 장면 명령을 쓸 수 없습니다.');
      const next = prose(content, o);
      content = next.body;
      offset = next.offset;
      if (content.length > 1048576) bad('본문이 너무 깁니다.');
    }
    const after = name ? title : book ? describe(book, o) : content;
    if (book && after.length > 1048576) bad('원고가 너무 깁니다.');
    const label = name
      ? '제목'
      : book
        ? [o.chapter && o.chapter + '화', o.scene && '장면 ' + o.scene].filter(Boolean).join(' ') || '원고'
        : '본문';
    changes.push({ label, ...excerpt(before, after) });
  }
  if (book)
    try {
      content = validated(book);
      scene ??= book.chapters[0].scenes[0].id;
    } catch {
      bad('회차와 장면 구조, 길이를 확인하세요.');
    }
  if (title.length > 160 || /[\r\n]/.test(title) || (!book && content.includes('<!-- folio-')))
    bad('제목이나 문서 구조를 확인하세요.');
  if (title === base.title && content === base.content) bad('변경된 내용이 없습니다.');
  if (new TextEncoder().encode(content).length > 1048576) bad('문서 크기 제한을 넘었습니다.');
  return { content, title, changes, scene, offset, deletion: removed.join(', ') };
}
function describe(book: Book, o: Operation) {
  const c = book.chapters[(o.chapter ?? 1) - 1];
  if (o.op === 'bookMemo') return book.memo;
  if (o.op === 'chapterMemo') return c?.memo ?? '';
  if (o.op === 'sceneMemo') return c?.scenes[(o.scene ?? 1) - 1]?.memo ?? '';
  return book.chapters
    .map((c) => [c.title, ...c.scenes.map((s) => s.title + '\n' + s.body)].join('\n'))
    .join('\n');
}
export function excerpt(before: string, after: string) {
  let i = 0,
    j = 0;
  while (i < before.length && before[i] === after[i]) i++;
  while (j < Math.min(before.length, after.length) - i && before.at(-1 - j) === after.at(-1 - j)) j++;
  return { before: before.slice(i, before.length - j), after: after.slice(i, after.length - j) };
}
const overlap = (): never => {
  throw Error('이후 변경과 겹쳐 되돌리지 않았습니다. 해당 부분을 먼저 확인하세요.');
};
function spans(a: string, b: string) {
  const parts =
    a.length + b.length > 180000 ? undefined : diffChars(a, b, { maxEditLength: 3000, timeout: 450 });
  if (!parts) {
    const change = excerpt(a, b);
    let start = 0;
    while (start < a.length && a[start] === b[start]) start++;
    return [{ start, end: start + change.before.length, value: change.after }];
  }
  let offset = 0;
  const out: { start: number; end: number; value: string }[] = [];
  for (const p of parts) {
    if (!p.added && !p.removed) {
      offset += p.value.length;
      continue;
    }
    if (out.at(-1)?.end !== offset) out.push({ start: offset, end: offset, value: '' });
    if (p.removed) out.at(-1)!.end = offset += p.value.length;
    else out.at(-1)!.value += p.value;
  }
  return out;
}
export function mergeText(saved: string, prior: string, current: string) {
  if (saved === current) return prior;
  if (saved === prior) return current;
  // Fast path for later changes around a large contiguous edit.
  const at = current.indexOf(saved);
  if (saved && at >= 0 && at === current.lastIndexOf(saved))
    return current.slice(0, at) + prior + current.slice(at + saved.length);
  const edits = spans(saved, prior);
  const later = spans(saved, current);
  for (const a of edits)
    for (const b of later) {
      if (
        (a.start < b.end && b.start < a.end) ||
        (a.start === b.start && a.start === a.end && b.start === b.end)
      )
        overlap();
    }
  let out = saved;
  for (const s of [...edits, ...later].sort((a, b) => b.start - a.start || b.end - a.end))
    out = out.slice(0, s.start) + s.value + out.slice(s.end);
  return out;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function mergeRows<T extends { id: string }>(
  saved: T[],
  prior: T[],
  current: T[],
  merge: (a: T, b: T, c: T) => T,
) {
  const ids = (rows: T[]) => rows.map((r) => r.id);
  const changed = !same(ids(saved), ids(prior));
  let order = current;
  if (changed) {
    // A later independent addition stays next to its surviving sibling.
    const known = new Set(ids(saved));
    const remaining = new Set(ids(current));
    const originalOrder = ids(saved).filter((id) => remaining.has(id));
    if (
      !same(
        originalOrder,
        ids(current).filter((id) => known.has(id)),
      )
    )
      return overlap();
    order = prior.filter((r) => !known.has(r.id) || remaining.has(r.id));
    for (let i = 0; i < current.length; i++) {
      const row = current[i];
      if (known.has(row.id)) continue;
      if (order.some((r) => r.id === row.id)) return overlap();
      const next = current.slice(i + 1).find((x) => order.some((y) => x.id === y.id));
      order.splice(next ? order.findIndex((r) => r.id === next.id) : order.length, 0, row);
    }
  }
  for (const r of saved)
    if (
      !prior.some((p) => p.id === r.id) &&
      !same(
        r,
        current.find((c) => c.id === r.id),
      )
    )
      overlap();
  for (const r of prior)
    if (!current.some((c) => c.id === r.id) && saved.some((s) => s.id === r.id && !same(s, r))) overlap();
  return order.map((r) => {
    const a = saved.find((s) => s.id === r.id),
      b = prior.find((s) => s.id === r.id),
      c = current.find((s) => s.id === r.id);
    return a && b && c ? merge(a, b, c) : r;
  });
}
export function revert(saved: Draft, prior: Draft, current: Draft): Draft {
  const title = mergeText(saved.title, prior.title, current.title);
  if (saved.content === current.content) return { title, content: prior.content };
  const a = decodeBook(saved.content),
    b = decodeBook(prior.content),
    c = decodeBook(current.content);
  if (!a && !b && !c) return { title, content: mergeText(saved.content, prior.content, current.content) };
  if (!a || !b || !c) return overlap();
  c.memo = mergeText(a.memo, b.memo, c.memo);
  c.chapters = mergeRows(a.chapters, b.chapters, c.chapters, (x, y, z) => ({
    ...z,
    title: mergeText(x.title, y.title, z.title),
    memo: mergeText(x.memo, y.memo, z.memo),
    scenes: mergeRows(x.scenes, y.scenes, z.scenes, (x, y, z) => ({
      ...z,
      title: mergeText(x.title, y.title, z.title),
      memo: mergeText(x.memo, y.memo, z.memo),
      body: mergeText(x.body, y.body, z.body),
    })),
  }));
  return { title, content: validated(c) };
}
