import { useLayoutEffect } from 'react';
import { rpc, select } from '../../lib/api';
import type { MyProfile, DocumentRow, Revision } from '../../lib/types';
import { decodeBook, validated, readable } from '../../scenario/model';
import { passages } from './passages';
import { emitAppEvent } from '../../lib/events';
type Head = Pick<
  DocumentRow,
  'id' | 'title' | 'kind' | 'head_rev_id' | 'head_rev_no' | 'latest_published_rev_id'
>;
export type Snapshot = { id: number; title: string; base: number; content: string };
export type Edit = { id: number; before: string; after: string };
export type Change = Edit & { title: string; base: number; rev: number; offset: number; scene?: string };
type Editor = {
  id: number;
  snapshot: () => Snapshot | null;
  verify: () => Promise<boolean>;
  saved: (next: Snapshot, change: Change, previous: Snapshot) => void;
};
let editor: Editor | undefined;
export function useChatEditor(e: Editor) {
  useLayoutEffect(() => {
    editor = e;
    return () => {
      if (editor === e) editor = undefined;
    };
  });
}
export async function verifyUser(uid: string, write = false) {
  const [me] = await rpc<MyProfile[]>('get_my_profile');
  if (
    !me ||
    me.id !== uid ||
    me.status !== 'active' ||
    me.must_change_password ||
    !['editor', 'admin', 'viewer'].includes(me.role) ||
    (write && me.role === 'viewer')
  )
    throw Error('현재 계정에 필요한 권한이 없습니다.');
  return me;
}
const unavailable = '기획서를 읽을 수 없습니다. 권한과 문서 번호를 확인하세요.';
export const conflict = '문서나 편집 상태가 바뀌었습니다. 최신 내용을 다시 읽고 요청해 주세요.';
const locked = '다른 사람이 편집 중이거나 편집 잠금을 확인하지 못했습니다.';
export async function head(id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) throw Error(unavailable);
  const row = await select<Head>((db) =>
    db
      .from('v_documents')
      .select('id,title,kind,head_rev_id,head_rev_no,latest_published_rev_id')
      .eq('id', id)
      .is('deleted_at', null)
      .single(),
  ).catch(() => null);
  if (row?.id !== id) throw Error(unavailable);
  return row;
}
async function snapshot(
  d: Head,
  version?: number | 'published' | 'head',
  published?: number,
): Promise<Snapshot> {
  if (!published && (!version || version === 'head') && editor?.id === d.id) {
    const local = editor.snapshot();
    if (local && local.base === d.head_rev_no) return local;
  }
  const rev = await select<Pick<Revision, 'title' | 'content' | 'rev_no' | 'document_id'>>((db) => {
    const q = db.from('doc_revisions').select('document_id,title,content,rev_no').eq('document_id', d.id);
    return (
      published
        ? q.eq('version_no', published)
        : typeof version === 'number'
          ? q.eq('rev_no', version)
          : q.eq('id', version === 'published' ? d.latest_published_rev_id : d.head_rev_id)
    ).single();
  }).catch(() => null);
  if (!rev || rev.document_id !== d.id || typeof rev.content !== 'string') throw Error(unavailable);
  return { id: d.id, title: rev.title, base: rev.rev_no, content: rev.content };
}
function text(d: Head, s: Snapshot) {
  return d.kind === 'canvas'
    ? passages(s.content, true)
        .map((p) => p.text)
        .join('\n')
    : readable(s.content);
}
export type Tool = {
  action: 'list' | 'search' | 'read' | 'revisions';
  id?: number;
  version?: number | 'published' | 'head';
  published?: number;
  offset?: number;
  query?: string;
};
export async function lookup(
  req: Tool,
  seen: Map<number, Snapshot>,
  record: (name: string) => void,
  guard: () => void,
) {
  const skip = req.offset ?? 0;
  if (!Number.isSafeInteger(skip) || skip < 0) throw Error(unavailable);
  if (req.action === 'list' || req.action === 'search') {
    const query = String(req.query ?? '')
      .trim()
      .slice(0, 100)
      .toLowerCase();
    const size = req.action === 'list' ? 40 : 12;
    const docs = await select<Head[]>((db) =>
      db
        .from('v_documents')
        .select('id,title,kind,head_rev_id,head_rev_no,latest_published_rev_id')
        .is('deleted_at', null)
        .order('id')
        .range(skip, skip + size),
    );
    const items = [];
    for (const d of docs.slice(0, size)) {
      guard();
      const item = { id: d.id, title: d.title, rev: d.head_rev_no, kind: d.kind };
      if (req.action === 'list' || d.title.toLowerCase().includes(query)) {
        items.push(item);
        record(d.title);
        continue;
      }
      const s = await snapshot(d, 'head');
      const body = text(d, s);
      const pos = body.toLowerCase().indexOf(query);
      if (pos >= 0) {
        items.push({ ...item, excerpt: body.slice(Math.max(0, pos - 80), pos + 160) });
        record(d.title);
      }
    }
    return { items, next: docs.length > size ? skip + size : null };
  }
  const d = await head(req.id!);
  if (req.action === 'revisions') {
    const rows = await select<unknown[]>((db) =>
      db
        .from('doc_revisions')
        .select('rev_no,version_no,title')
        .eq('document_id', d.id)
        .order('rev_no', { ascending: false })
        .range(skip, skip + 30),
    );
    record(d.title);
    return { items: rows.slice(0, 30), next: rows.length > 30 ? skip + 30 : null };
  }
  if (req.action !== 'read') throw Error(unavailable);
  if (req.published !== undefined && (!Number.isSafeInteger(req.published) || req.published < 1))
    throw Error(unavailable);
  const s = await snapshot(d, req.version, req.published);
  if (!req.published && (!req.version || req.version === 'head' || s.base === d.head_rev_no))
    seen.set(s.id, s);
  record(s.title + ' · r' + s.base);
  const body = text(d, s);
  let end = Math.min(skip + 9000, body.length);
  if (end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1])) end--;
  return {
    id: s.id,
    title: s.title,
    rev: s.base,
    kind: d.kind,
    content: body.slice(skip, end),
    next: end < body.length ? end : null,
  };
}

// Only replace a unique prose span. Never reserialize Markdown, or ask a model
// to rebuild the index and metadata stored at the end of a manuscript.
export function patch(content: string, { before, after }: Edit) {
  if (
    typeof before !== 'string' ||
    typeof after !== 'string' ||
    !before.trim() ||
    !after.trim() ||
    before === after ||
    before.length > 2400 ||
    after.length > 6000 ||
    [before, after].some((t) =>
      /[\0\r\n<>]|!\[|\]\(|\[\[|DOC-\d|att:|^\s*(?:#{1,6} |>|:::|~~~|[-*] )/i.test(t),
    )
  )
    throw Error('링크나 서식을 제외하고 한 문장씩 수정해 주세요.');
  const book = decodeBook(content);
  if (!book && content.includes('<!-- folio-manuscript')) throw Error('원고 구조를 확인할 수 없습니다.');
  const fields = book
    ? book.chapters.flatMap((c) => c.scenes.map((s) => ({ id: s.id, body: s.body })))
    : [{ id: undefined, body: content }];
  const matches = fields.filter((s) => s.body.includes(before));
  if (matches.length !== 1) throw Error('고칠 문장을 한 곳으로 특정할 수 없습니다.');
  const { body, id } = matches[0];
  const offset = body.indexOf(before);
  if (offset !== body.lastIndexOf(before)) throw Error('같은 문장이 여러 곳에 있습니다.');
  const start = body.lastIndexOf('\n', offset - 1) + 1;
  const prefix = body.slice(start, offset);
  const suffix = body.slice(offset + before.length).split('\n')[0];
  const protectedRef = /(?:DOC|ITEM|ISSUE|BUILD|MSG)-[\w.@-]+|(?:https?:\/\/|att:)\S+/gi;
  const refs = (part: string) => JSON.stringify(part.match(protectedRef) ?? []);
  if (refs(prefix + before + suffix) !== refs(prefix + after + suffix))
    throw Error('문서 링크는 직접 수정해 주세요.');
  if (
    /(\]\([^)]*|<[^>]*|\[[^\]]*)$/.test(prefix) ||
    /^[^<]*>/.test(suffix) ||
    /[\[\]|\x60]/.test(before + after) ||
    body.slice(0, offset).lastIndexOf('<!--') > body.slice(0, offset).lastIndexOf('-->')
  )
    throw Error('문서 링크나 구조는 직접 수정해 주세요.');
  const next = body.slice(0, offset) + after + body.slice(offset + before.length);
  if (!book) return { content: next, offset };
  const scene = book.chapters.flatMap((c) => c.scenes).find((s) => s.id === id)!;
  scene.body = next;
  return { content: validated(book), offset, scene: id };
}
// Undo uses the exact location in the immutable revision. The replacement
// itself can be common text, or longer than the normal search limit.
function revertSpan(content: string, change: Change) {
  const { offset, scene, before, after } = change;
  const book = decodeBook(content);
  const target = book?.chapters.flatMap((c) => c.scenes).find((s) => s.id === scene);
  if (book ? !target : scene !== undefined) throw Error(conflict);
  const body = target?.body ?? content;
  if (offset < 0 || !body.startsWith(after, offset)) throw Error(conflict);
  const restored = body.slice(0, offset) + before + body.slice(offset + after.length);
  if (book && target) {
    target.body = restored;
    return { content: validated(book), offset, scene };
  }
  return { content: restored, offset, scene };
}
const busy = new Set<number>();
export async function saveEdit(
  uid: string,
  ai: string,
  edit: Edit,
  base: Snapshot,
  guard: () => void,
  undo?: Change,
) {
  const id = edit.id;
  if (id !== base.id || busy.has(id)) throw Error(conflict);
  busy.add(id);
  let token: string | undefined;
  try {
    guard();
    await verifyUser(uid, true);
    const d = await head(id);
    if (d.kind !== 'markdown') throw Error('캔버스는 읽기와 대화만 가능합니다.');
    if (base.base !== d.head_rev_no) throw Error(conflict);
    const current = editor?.id === id ? editor : undefined;
    const next = undo ? revertSpan(base.content, undo) : patch(base.content, edit);
    if (new TextEncoder().encode(next.content).length > 1048576) throw Error('문서 크기 제한을 넘었습니다.');
    guard();
    if (!current) {
      const original = await snapshot(d, base.base);
      if (original.content !== base.content || original.title !== base.title) throw Error(conflict);
      const lease = await rpc<{ acquired: boolean; token?: string }>('acquire_edit_lease', {
        p_document_id: id,
        p_client_label: 'Folio AI',
      });
      if (!lease.acquired || !lease.token) throw Error(locked);
      token = lease.token;
    }
    await verifyUser(uid, true);
    if ((await head(id)).head_rev_no !== base.base) throw Error(conflict);
    const verified = current
      ? await current.verify()
      : (await rpc<{ status: string }>('renew_edit_lease', { p_document_id: id, p_token: token })).status ===
        'ok';
    if (!verified) throw Error(locked);
    const live = editor?.id === id ? editor : undefined;
    const local = live?.snapshot();
    if (
      !!live !== !!current ||
      (live &&
        (!local || local.base !== base.base || local.content !== base.content || local.title !== base.title))
    )
      throw Error(conflict);
    guard();
    const result = await rpc<{ rev_no: number }>('save_document', {
      p_id: id,
      p_base_rev_no: base.base,
      p_title: base.title,
      p_content: next.content,
      p_change_note: (undo ? 'AI 수정 되돌리기 · ' : 'AI 문장 수정 · ') + ai,
    }).catch(() => {
      throw Error(conflict);
    });
    const change: Change = {
      ...edit,
      base: base.base,
      rev: result.rev_no,
      offset: next.offset,
      title: base.title,
      scene: next.scene,
    };
    if (live && editor?.id === id)
      editor.saved({ ...base, base: result.rev_no, content: next.content }, change, base);
    emitAppEvent({ type: 'doc:saved', docId: id, revNo: result.rev_no });
    return change;
  } finally {
    if (token) await rpc('release_edit_lease', { p_document_id: id, p_token: token }).catch(() => {});
    busy.delete(id);
  }
}
export async function undoEdit(uid: string, ai: string, c: Change, guard: () => void) {
  const d = await head(c.id);
  if (d.head_rev_no !== c.rev) throw Error('이후에 저장된 변경이 있어 되돌리지 않았습니다.');
  const s = await snapshot(d, c.rev);
  return saveEdit(uid, ai, { id: c.id, before: c.after, after: c.before }, s, guard, c);
}
