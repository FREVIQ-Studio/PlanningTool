import { passages } from '../core/passages';
// Read-only shared engine for the desktop and pt. Scope 0 means latest published.
import type { DocumentRow, BuildItem, Revision } from '../../lib/types';

export type Doc = Pick<
  DocumentRow,
  'id' | 'kind' | 'deleted_at' | 'latest_published_rev_id' | 'latest_version_no'
>;
export type Pin = Pick<
  BuildItem,
  'build_id' | 'document_id' | 'status' | 'pinned_revision_id' | 'pinned_version_no'
>;
export type Rev = Pick<Revision, 'id' | 'document_id' | 'version_no' | 'title' | 'content'>;
export type Ref = { docId: string; revision: string; blockId: string };
export type Passage = Ref & {
  title: string;
  text: string;
  revisionId: number;
  base?: number;
  vector?: number[];
};
export type Hit = Omit<Passage, 'vector'> & { score: number };
export type Target = { doc: number; id: number; version: number; canvas: boolean; draftRev?: number };
export type Choice = Doc & Pick<DocumentRow, 'title' | 'head_rev_id' | 'head_rev_no'>;
export type Selection = { id: number; current: boolean; expected?: number | null };

export async function documentChoices(read: Reader) {
  const rows = await pages<Choice>(
    read,
    'v_documents',
    'id,title,kind,deleted_at,head_rev_id,head_rev_no,latest_published_rev_id,latest_version_no',
  );
  return rows.filter((d) => d.deleted_at === null).sort((a, b) => a.title.localeCompare(b.title, 'ko'));
}
const revisionTag = (t: Target) => (t.draftRev ? 'r' + t.draftRev : String(t.version));
export type Reader = <T>(
  table: string,
  columns: string,
  after: number,
  filter?: [string, number[]],
) => Promise<T[]>;

export function targets(docs: Doc[], pins: Pin[], build: number): Target[] {
  const live = new Map(docs.filter((d) => d.deleted_at === null).map((d) => [d.id, d]));
  const result = new Map<number, Target>();
  function add(doc: number | null, id: number | null, version: number | null) {
    if (doc && id && version && live.has(doc))
      result.set(id, { doc, id, version, canvas: live.get(doc)?.kind === 'canvas' });
  }
  if (build === 0) for (const d of live.values()) add(d.id, d.latest_published_rev_id, d.latest_version_no);
  else
    for (const p of pins)
      if (p.build_id === build && ['todo', 'in_progress', 'done'].includes(p.status))
        add(p.document_id, p.pinned_revision_id, p.pinned_version_no);
  return [...result.values()];
}

export async function pages<T extends { id: number }>(
  read: Reader,
  table: string,
  cols: string,
  filter?: [string, number[]],
) {
  const rows: T[] = [];
  let after = 0;
  for (;;) {
    const batch = await read<T>(table, cols, after, filter);
    rows.push(...batch);
    if (batch.length < 100) return rows;
    const last = batch[batch.length - 1].id;
    if (!(last > after)) throw Error();
    after = last;
  }
}
export async function manifest(read: Reader, scopes: number[], selection?: Selection) {
  if (selection?.id) {
    if (scopes.length !== 1 || scopes[0] !== 0) throw Error('기획서 한 건과 빌드를 혼합할 수 없습니다.');
    const [d] = await read<Choice>(
      'v_documents',
      'id,kind,deleted_at,head_rev_id,head_rev_no,latest_published_rev_id,latest_version_no',
      0,
      ['id', [selection.id]],
    );
    if (!d || d.id !== selection.id || d.deleted_at !== null) throw Error();
    const id = selection.current ? d.head_rev_id : d.latest_published_rev_id;
    if (selection.expected !== undefined && selection.expected !== id)
      throw Error('선택한 리비전이 바뀌었습니다.');
    if (!id) return [[]];
    const [r] = await read<Rev & { rev_no: number }>('doc_revisions', 'id,document_id,rev_no,version_no', 0, [
      'id',
      [id],
    ]);
    if (!r || r.id !== id || r.document_id !== d.id) throw Error();
    if (
      selection.current ? r.rev_no !== d.head_rev_no : !r.version_no || r.version_no !== d.latest_version_no
    )
      throw Error();
    if (r.version_no === null && (!selection.current || !r.rev_no)) throw Error();
    return [
      [
        {
          doc: d.id,
          id,
          canvas: d.kind === 'canvas',
          version: r.version_no ?? 0,
          ...(r.version_no === null ? { draftRev: r.rev_no } : {}),
        },
      ],
    ];
  }
  const docs = await pages<Doc>(
    read,
    'v_documents',
    'id,kind,deleted_at,latest_published_rev_id,latest_version_no',
  );
  const builds = scopes.filter(Boolean);
  const pins = builds.length
    ? await pages<Pin & { id: number }>(
        read,
        'v_build_items',
        'id,build_id,status,document_id,pinned_revision_id,pinned_version_no',
        ['build_id', builds],
      )
    : [];
  const groups = scopes.map((b) => targets(docs, pins, b));
  // Revalidate access to immutable rows even when the cached body can be reused.
  const ids = [...new Set(groups.flat().map((t) => t.id))];
  const visible = new Map<number, Pick<Rev, 'id' | 'document_id' | 'version_no'>>();
  for (let i = 0; i < ids.length; i += 80) {
    const rows = await read<Pick<Rev, 'id' | 'document_id' | 'version_no'>>(
      'doc_revisions',
      'id,document_id,version_no',
      0,
      ['id', ids.slice(i, i + 80)],
    );
    for (const r of rows) visible.set(r.id, r);
  }
  return groups.map((group) =>
    group.filter((t) => {
      const rev = visible.get(t.id);
      return rev?.document_id === t.doc && rev.version_no === t.version;
    }),
  );
}

export function split(t: Target, r: Rev & { rev_no?: number }): Passage[] {
  if (r.id !== t.id || r.document_id !== t.doc) return [];
  if (
    t.draftRev
      ? r.version_no !== null || r.rev_no !== t.draftRev
      : !r.version_no || r.version_no !== t.version
  )
    return [];
  return passages(r.content, t.canvas).map((p) => ({
    ...p,
    docId: String(t.doc),
    revision: revisionTag(t),
    revisionId: r.id,
    base: r.rev_no,
    title: r.title,
  }));
}

export type Index = Map<number, Passage[]>;
export async function refresh(read: Reader, groups: Target[][], previous: Index) {
  const index: Index = new Map();
  const wanted = new Map(groups.flat().map((t) => [t.id, t]));
  for (const [id, rows] of previous) {
    const t = wanted.get(id);
    if (t && rows.length && rows.every((r) => r.docId === String(t.doc) && r.revision === revisionTag(t)))
      index.set(id, rows);
  }
  const missing = [...wanted.keys()].filter((id) => !index.has(id));
  for (let i = 0; i < missing.length; i += 30) {
    const ids = missing.slice(i, i + 30);
    const rows = await read<Rev>('doc_revisions', 'id,document_id,rev_no,version_no,title,content', 0, [
      'id',
      ids,
    ]);
    for (const row of rows) if (ids.includes(row.id)) index.set(row.id, split(wanted.get(row.id)!, row));
  }
  return index;
}

const words = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
export function rank(index: Index, group: Target[], query: string, vector?: number[]): Hit[] {
  const keys = words(query);
  const hits: Hit[] = [];
  for (const t of group)
    for (const { vector: v, ...p } of index.get(t.id) ?? []) {
      const body = words(p.title + ' ' + p.text).join(' ');
      const lexical = keys.filter((k) => body.includes(k)).length / Math.max(keys.length, 1);
      const cosine = vector && v ? v.reduce((a, x, i) => a + x * vector[i], 0) : 0;
      if (lexical || cosine >= 0.28) hits.push({ ...p, score: lexical * 0.65 + cosine });
    }
  return hits.sort((a, b) => b.score - a.score).slice(0, 10);
}

export function verify(raw: string, hits: Hit[]) {
  try {
    const data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    if (
      typeof data.answer !== 'string' ||
      !data.answer.trim() ||
      data.answer.includes('미정') ||
      !Array.isArray(data.sources) ||
      !data.sources.length
    )
      return;
    const sources: Hit[] = [];
    for (const ref of data.sources) {
      const hit = hits.find(
        (h) => h.docId === ref.docId && h.revision === ref.revision && h.blockId === ref.blockId,
      );
      if (
        !hit ||
        typeof ref.quote !== 'string' ||
        ref.quote.trim().length < 4 ||
        !hit.text.includes(ref.quote)
      )
        return;
      if (!sources.includes(hit)) sources.push(hit);
    }
    return { answer: data.answer as string, sources };
  } catch {
    return;
  }
}
