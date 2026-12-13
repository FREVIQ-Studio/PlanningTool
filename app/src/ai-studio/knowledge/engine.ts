import { z } from 'zod';
export const kinds = [
  '인물',
  'NPC',
  '지역',
  '세력',
  '아이템',
  '선박',
  '퀘스트',
  '시스템',
  '스킬',
  '몬스터',
  '설정',
  '용어',
] as const;
export type Doc = { id: number; rev: number; title: string; content: string };
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n]+$/);
const pointer = z.object({
  docId: z.number().int().positive(),
  rev: z.number().int().positive(),
  line: z.number().int().positive(),
});
export const entry = z.object({
  name,
  kind: z.enum(kinds),
  aliases: z.array(name).max(30),
  summary: z.string().max(2000),
  locked: z.boolean(),
  sources: z.array(pointer).max(100).optional(),
});
export type Entry = z.infer<typeof entry>;
export const states = ['검토 중', '해소', '무시'] as const;
const review = z.object({ status: z.enum(states), issue: z.number().int().positive().optional() });
const book = z.object({
  entries: z.array(entry).max(500),
  reviews: z.record(z.string().startsWith('pair:'), review),
});
export type Book = z.infer<typeof book>;
export const wikiTitle = '[AI 스튜디오] 게임 위키';
export const key = (s: string) => s.normalize('NFC').trim().toLowerCase();
export const names = (e: Entry) => [e.name, ...e.aliases].map(key);
export const empty = (): Book => ({ entries: [], reviews: {} });
function validate(b: Book) {
  const result = book.safeParse(b);
  if (!result.success) throw Error('이름·별칭은 1~80자, 설명은 2천 자, 용어는 500개까지 가능합니다.');
  const all = b.entries.flatMap(names);
  if (new Set(all).size !== all.length) throw Error('이름이나 별칭이 중복됩니다. 병합하거나 수정하세요.');
  return result.data;
}
export function edit(b: Book, next: Entry, original?: Entry, merge?: Entry) {
  if (original?.locked || merge?.locked) throw Error('확정 용어는 보호됩니다.');
  if (merge)
    next = {
      ...next,
      sources: [...(next.sources ?? []), ...(merge.sources ?? [])].slice(0, 100),
      aliases: [...new Set([...next.aliases, merge.name, ...merge.aliases])],
      summary: [next.summary, merge.summary].filter(Boolean).join('\n'),
    };
  return validate({ ...b, entries: [next, ...b.entries.filter((e) => e !== original && e !== merge)] });
}
const marker = '## 스튜디오 데이터 (자동 생성)\n~~~json\n';
export function serialize(b: Book) {
  const safe = (s: string) => s.replace(/[\\`*_{}[\]()<>#+.!|~\-]/g, '\\$&').replace(/\n/g, '\n> ');
  const checked = validate(b);
  return (
    checked.entries
      .map(
        (e) =>
          '### ' +
          safe(e.name) +
          ' · ' +
          e.kind +
          (e.locked ? ' · 확정' : '') +
          '\n\n> ' +
          safe(e.aliases.join(', ')) +
          '\n> ' +
          safe(e.summary),
      )
      .join('\n\n') +
    '\n\n' +
    marker +
    JSON.stringify(checked).replaceAll('<', '\\u003c') +
    '\n~~~'
  );
}
export function restore(text: string) {
  try {
    const b = validate(
      book.parse(JSON.parse(text.slice(text.lastIndexOf(marker) + marker.length).split('\n~~~')[0])),
    );
    if (serialize(b).trim() === text.trim()) return b;
  } catch {
    /* preserve manual edits */
  }
  throw Error('위키 형식이 바뀌었습니다. 원본을 확인하세요. 덮어쓰기를 중단했습니다.');
}
export type Ref = { docId: number; rev: number; line: number; text: string };
function lines(d: Doc): Ref[] {
  let fence = '';
  return d.content.split(/\r?\n/).flatMap((s, i) => {
    const text = s.trim();
    const m = text.match(/^(~{3,}|`{3,})/);
    if (m) {
      fence = fence ? (m[1].startsWith(fence) ? '' : fence) : m[1];
      return [];
    }
    return !text || fence ? [] : [{ docId: d.id, rev: d.rev, line: i + 1, text }];
  });
}
const typed = new RegExp(
  '^(?:\\[)?(' + kinds.join('|') + ')(?:\\]|\\s*[:：=]|\\s+)[ \\t]*([^|:：,()\\[\\]—–]+)',
  'i',
);
const field = /^(.{1,64}?)\s*[:：=]\s*(.{1,160})$/;
const clean = (s: string) =>
  s
    .replace(/^#{1,6}\s+|^[-+>]\s+/, '')
    .replaceAll('**', '')
    .trim();
function definition(text: string): Entry | undefined {
  const s = clean(text),
    m = s.match(typed);
  const title = m?.[2].trim() ?? (text.startsWith('#') ? s : s.match(/^\[\[(.+?)\]\]/)?.[1]);
  if (!title || title.length > 80) return;
  const aliases = (s.match(/\((?:별칭[:：]?\s*)?([^)]+)\)/)?.[1] ?? '')
    .split(/[,/]/)
    .map((a) => a.trim())
    .filter((a) => a && key(a) !== key(title) && a.length <= 80);
  return {
    name: title,
    kind: kinds.find((k) => key(k) === key(m?.[1] ?? '')) ?? '용어',
    aliases,
    summary: text.slice(0, 300),
    locked: false,
  };
}
// Restrict sentence inference to explicit possessives to avoid treating every number as a stat.
const sentence =
  /^([\p{L}\d·_-]{1,32})의\s+([\p{L}\d ]{1,24}?)(?:은|는)\s+([^.!?]{1,80}?)(?:이다|다|입니다)?[.!?]?$/u;
export function proposals(docs: Doc[], saved: Entry[] = []) {
  const seen = new Set(saved.flatMap(names)),
    result: Entry[] = [];
  for (const d of docs)
    for (const r of lines(d)) {
      let e = definition(r.text);
      const claim = clean(r.text).match(sentence);
      if (!e && claim) e = { name: claim[1], kind: '용어', aliases: [], summary: r.text, locked: false };
      if (!e && r.text.startsWith('|')) {
        const cells = r.text
          .split('|')
          .slice(1)
          .map((x) => x.trim());
        const kind = kinds.find((k) => key(k) === key(cells[0]));
        const title = kind ? cells[1] : cells[0];
        if (title && title.length <= 80 && !/^(:?-+:?|이름|분류|명칭|항목|종류|ID|Name)$/i.test(title))
          e = {
            name: title,
            kind: kind ?? '용어',
            summary: r.text.slice(0, 300),
            aliases: [],
            locked: false,
          };
      }
      if (!e || seen.has(key(e.name))) continue;
      if (result.length >= 500) return result;
      result.push(e);
      names(e).forEach((n) => seen.add(n));
    }
  return result;
}
export function aiSuggestions(response: string, d: Doc) {
  const schema = z.array(entry.omit({ locked: true, sources: true })).max(60);
  try {
    const data = schema.parse(
      JSON.parse(
        response
          .trim()
          .replace(/^~~~json\s*|~~~$/g, '')
          .replace(/^```(?:json)?\s*|```$/g, ''),
      ),
    );
    const source = key(d.content);
    return data.filter((e) => source.includes(key(e.name))).map((e) => ({ ...e, locked: false }));
  } catch {
    throw Error('AI 응답 형식이 올바르지 않습니다. 원문과 저장 내용은 유지됩니다.');
  }
}
export type Fact = { subject: string; field: string; value: string; ref: Ref };
export type Pair = { id: string; a: Fact; b: Fact };
export function analyze(docs: Doc[], entries: Entry[]) {
  const lookup = new Map<string, string>();
  for (const e of entries) for (const n of names(e)) if (!lookup.has(n)) lookup.set(n, e.name);
  const prefixes = [...lookup.keys()].sort((a, b) => b.length - a.length);
  const refs = new Map(entries.map((e) => [e.name, [] as Ref[]]));
  const edges = new Map(entries.map((e) => [e.name, new Map<string, Ref>()]));
  const facts: Fact[] = [],
    groups = new Map<string, Fact>(),
    pairs: Pair[] = [];
  function add(f: Fact) {
    const group = JSON.stringify([key(f.subject), key(f.field)]);
    const old = groups.get(group);
    facts.push(f);
    if (!old) groups.set(group, f);
    else if ((lookup.get(key(old.value)) ?? key(old.value)) !== (lookup.get(key(f.value)) ?? key(f.value))) {
      const stamp = (x: Fact) => [x.ref.docId, x.ref.rev, x.ref.line, x.field, x.value];
      pairs.push({ id: 'pair:' + JSON.stringify([f.subject, stamp(old), stamp(f)]), a: old, b: f });
    }
  }
  for (const d of docs) {
    let topic = d.title,
      header: string[] = [];
    for (const r of lines(d)) {
      const s = clean(r.text),
        def = definition(r.text);
      const attribute =
        def &&
        !r.text.startsWith('#') &&
        !!s.match(field) &&
        refs.has(topic) &&
        ['지역', '세력', '선박', '아이템'].includes(def.kind);
      if (def && !attribute) topic = lookup.get(key(def.name)) ?? def.name;
      const lower = key(s),
        hits = new Set<string>();
      for (const [n, canonical] of lookup) if (lower.includes(n)) hits.add(canonical);
      const cells = s.startsWith('|')
        ? s
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((x) => x.trim())
        : [];
      if (!cells.length) header = [];
      else if (!header.length) header = cells;
      else if (!/^:?-+:?$/.test(cells[0]) && cells[0]) {
        const column = kinds.some((k) => key(k) === key(cells[0])) && cells[1] ? 1 : 0;
        const subject = lookup.get(key(cells[column])) ?? cells[column];
        cells.forEach((value, i) => {
          if (i > column && header[i] && value) add({ subject, field: header[i], value, ref: r });
        });
      }
      const claim = !def && s.match(sentence);
      if (claim) {
        const subject = lookup.get(key(claim[1])) ?? claim[1];
        add({ subject, field: claim[2].trim(), value: claim[3].trim(), ref: r });
      }
      const m =
        !claim &&
        !cells.length &&
        (!def || attribute) &&
        (s.match(field) ?? s.match(/^(.{1,64}?)\s+([+-]?\d+(?:\.\d+)?(?:%|초|분|개|회|m|kg)?)$/));
      if (m) {
        let subject = topic,
          attr = m[1].trim();
        const fieldName = key(attr);
        const prefix = prefixes.find((n) => fieldName.startsWith(n + ' '));
        if (prefix) {
          subject = lookup.get(prefix)!;
          attr = attr.slice(prefix.length).trim();
        } else if (!lookup.has(key(topic)) && attr.includes(' ')) {
          const i = attr.lastIndexOf(' ');
          subject = attr.slice(0, i);
          attr = attr.slice(i + 1);
        }
        add({ subject, field: attr, value: m[2].trim(), ref: r });
        if (refs.has(subject)) hits.add(subject);
      }
      if (refs.has(topic)) hits.add(topic);
      for (const n of hits) {
        refs.get(n)!.push(r);
        for (const other of hits) if (n !== other && !edges.get(n)!.has(other)) edges.get(n)!.set(other, r);
      }
    }
  }
  return { refs, edges, facts, pairs };
}
export function impact(before: Doc, after: Doc, others: Doc[], entries: Entry[], changed?: number[][]) {
  if (before.id !== after.id || before.rev >= after.rev) throw Error('같은 문서의 이전 리비전을 선택하세요.');
  const old = analyze([before], entries),
    now = analyze([after], entries),
    related = analyze(others, entries);
  const delta = (a: Ref[], b: Ref[], indices?: number[]) => {
    const counts = new Map<string, number>(),
      indexSet = indices ? new Set(indices) : undefined;
    b.forEach((r) => counts.set(r.text, (counts.get(r.text) ?? 0) + 1));
    return a.filter((r) => {
      if (indexSet) return indexSet.has(r.line);
      const count = counts.get(r.text) ?? 0;
      counts.set(r.text, count - 1);
      return count <= 0;
    });
  };
  const left = lines(before),
    right = lines(after);
  const removed = delta(left, right, changed?.[0]),
    added = delta(right, left, changed?.[1]);
  const affected = entries.flatMap(({ name }) => {
    const a = old.refs.get(name)!,
      b = now.refs.get(name)!;
    const lost = delta(a, b),
      gained = delta(b, a);
    if (!lost.length && !gained.length) return [];
    return [
      {
        name,
        lost,
        gained,
        dependencies: related.refs.get(name)!,
        neighbors: [...related.edges.get(name)!.keys()],
      },
    ];
  });
  return { removed, added, affected };
}
