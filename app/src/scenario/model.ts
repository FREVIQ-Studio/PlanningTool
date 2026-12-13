import { z } from 'zod';
import { schema, type Story } from '../ai-studio/story/model';
import type { TemplateChoice } from '../v3/templates';

export const scenarioMarker = '<!-- folio-manuscript:v1 -->\n';
const footer = '\n\n<!-- folio-index:v1 ';
const id = z.string().regex(/^[\w-]{1,64}$/);
const chapter = z
  .object({ id, title: z.string().max(160), memo: z.string(), scenes: schema.shape.scenes.min(1) })
  .strict();
export const kinds = ['인물', '장소', '사물'] as const;
const entry = z.object({ name: z.string().min(1).max(80), kind: z.enum(kinds), note: z.string() }).strict();
export type Entry = z.infer<typeof entry>;
const bookSchema = z
  .object({
    chapters: z.array(chapter).min(1),
    memo: z.string(),
    wiki: z.array(entry),
    quests: schema.shape.quests,
    hints: schema.shape.hints,
  })
  .strict();
export type Book = z.infer<typeof bookSchema>;
export type Chapter = Book['chapters'][number];
export type Scene = Story['scenes'][number];
export const newScene = (n: number): Scene => ({
  id: crypto.randomUUID(),
  title: '장면 ' + n,
  body: '',
  memo: '',
  lines: [],
});
export const newChapter = (n: number): Chapter => ({
  id: crypto.randomUUID(),
  title: n + '화',
  memo: '',
  scenes: [newScene(1)],
});
export const newBook = (): Book => ({ chapters: [newChapter(1)], memo: '', wiki: [], quests: [], hints: [] });
export const scenarioChoice: TemplateChoice = {
  id: 'folio-manuscript',
  label: '시나리오',
  description: '회차와 장면으로 나누어 집필',
  kind: 'markdown',
  icon: 'book',
  defaultDiscipline: null,
  body: '',
  initialContent: () => encodeBook(newBook()),
};

function toBase64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (let i = 0; i < bytes.length; i += 16384) s += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(s);
}
// The searchable text occurs once. Exact offsets keep newlines and literal Markdown intact.
export function encodeBook(book: Book) {
  book = bookSchema.parse(book);
  let prose = scenarioMarker;
  const chapters = book.chapters.map((c) => {
    prose += '\n## ' + c.title + '\n';
    return {
      ...c,
      scenes: c.scenes.map(({ body, ...s }) => {
        prose += '\n### ' + s.title + '\n\n';
        const start = prose.length;
        prose += body + '\n';
        for (const l of s.lines) prose += '\n' + l.speaker + ' — ' + l.text + '\n';
        return { ...s, start, length: body.length };
      }),
    };
  });
  return prose + footer + toBase64(JSON.stringify({ ...book, chapters })) + ' -->';
}
export function decodeBook(content: string): Book | null {
  if (!content.startsWith(scenarioMarker) || !content.endsWith(' -->')) return null;
  try {
    const i = content.lastIndexOf(footer);
    if (i < 0) return null;
    const raw = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        Uint8Array.from(atob(content.slice(i + footer.length, -4)), (x) => x.charCodeAt(0)),
      ),
    );
    const seen = new Set<string>();
    for (const c of raw.chapters) {
      if (seen.has(c.id)) return null;
      seen.add(c.id);
      for (const s of c.scenes) {
        if (
          seen.has(s.id) ||
          !Number.isSafeInteger(s.start) ||
          !Number.isSafeInteger(s.length) ||
          s.start < 0 ||
          s.length < 0 ||
          s.start + s.length > i
        )
          return null;
        seen.add(s.id);
        s.body = content.slice(s.start, s.start + s.length);
        delete s.start;
        delete s.length;
      }
    }
    const valid = bookSchema.parse(raw);
    return encodeBook(valid) === content ? valid : null;
  } catch {
    return null;
  }
}
export const isScenario = (content: string) => !!decodeBook(content);
export function readable(content: string) {
  return isScenario(content) ? content.slice(scenarioMarker.length, content.lastIndexOf(footer)) : content;
}
export function validated(book: Book) {
  const encoded = encodeBook(book);
  if (new TextEncoder().encode(encoded).length > 1048576)
    throw Error('1MB를 초과했습니다. 원고를 나누어 주세요.');
  if (!decodeBook(encoded)) throw Error('회차 구성이나 입력 길이를 확인하세요.');
  return encoded;
}

export type Evidence = { scene: string; offset: number; text: string };
export type Suggestion = Entry & { source: Evidence };
export function inspectBook(book: Book, active: string) {
  const refs: Evidence[] = [];
  const candidates = new Map<string, Suggestion>();
  for (const c of [...book.chapters].sort((a, b) => Number(b.id === active) - Number(a.id === active))) {
    for (const s of c.scenes) {
      for (const m of s.body.matchAll(/[^\n.!?。]+[.!?。]?/gu)) {
        const text = m[0].trim();
        if (!text) continue;
        const source = { scene: s.id, offset: m.index! + m[0].indexOf(text), text };
        refs.push(source);
        const add = (name: string, kind: Entry['kind']) => {
          if (
            name.length < 2 ||
            name.length > 40 ||
            candidates.has(name) ||
            /^(그녀|그들|우리|모두|그날|누군가|하나|이곳|무엇|자신|그것|그곳|아무도|사람|다시|그때|북쪽|남쪽|서쪽|동쪽|끝의|손바닥|한낮|것들|배들|바늘|불빛|수평선)$/.test(
              name,
            )
          )
            return;
          candidates.set(name, { name, kind, note: text.slice(0, 160), source });
        };
        for (const hit of text.matchAll(
          /(?:^|[\s“"'(])([가-힣A-Za-z]{2,12}?)(에서는|에서|에게|으로|은|는|가|이|를|을|와|과|의|에)(?=[\s,.!?]|$)/gu,
        )) {
          const [, name, post] = hit;
          add(
            name,
            /^(에서|에$|으로)/.test(post) ||
              /(마을|공원|항구|도시|역|성당|도서관|거리|광장|시장|왕국|숲)$/.test(name)
              ? '장소'
              : /^(을|를)$/.test(post) || /(시계|열쇠|검|나침반|반지|지도)$/.test(name)
                ? '사물'
                : '인물',
          );
        }
        for (const match of text.matchAll(/(?:^|\s)([가-힣A-Za-z]{2,12})[：:]/gu)) add(match[1], '인물');
      }
    }
  }
  const saved = new Set(book.wiki.map((e) => e.name));
  const suggestions = [...candidates.values()].filter((e) => !saved.has(e.name)).slice(0, 40);
  const names = [...new Set([...saved, ...suggestions.map((e) => e.name)])].slice(0, 80);
  const edges = new Map<string, { from: string; to: string; source: Evidence }>();
  for (const source of refs) {
    const hits = names.filter((n) => source.text.includes(n)).slice(0, 5);
    for (const [i, from] of hits.entries())
      for (const to of hits.slice(i + 1)) {
        const k = from + '\0' + to;
        if (!edges.has(k)) edges.set(k, { from, to, source });
      }
    if (edges.size >= 50) break;
  }
  return { refs, suggestions, edges: [...edges.values()] };
}
