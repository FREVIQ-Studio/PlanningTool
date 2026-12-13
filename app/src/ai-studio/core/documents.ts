import { useLayoutEffect } from 'react';
import { rpc, select } from '../../lib/api';
import type { MyProfile, DocumentRow, Revision } from '../../lib/types';
import { decodeBook, readable } from '../../scenario/model';
import { passages } from './passages';
import { emitAppEvent } from '../../lib/events';
type Head = Pick<
  DocumentRow,
  'id' | 'title' | 'kind' | 'head_rev_id' | 'head_rev_no' | 'latest_published_rev_id'
>;
export type Snapshot = { id: number; title: string; base: number; content: string };
import { applyBatch, revert, InvalidEdit, lostReferences, type Edit, type Draft, type Delta } from './edits';
import { asTextAnchor } from '../../lib/textAnchor';
export type { Edit } from './edits';
export type Change = {
  id: number;
  title: string;
  base: number;
  rev: number;
  offset: number;
  scene?: string;
  prior?: Draft;
  saved?: Draft;
  localBase?: boolean;
  changes: Delta[];
  warning?: string;
};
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
    const size = 60;
    const docs = await select<Head[]>((db) =>
      db
        .from('v_documents')
        .select('id,title,kind,head_rev_id,head_rev_no,latest_published_rev_id')
        .is('deleted_at', null)
        .gt('id', skip)
        .order('id')
        .limit(size + 1),
    );
    const items = [];
    const bodies = new Map<number, string>();
    if (req.action === 'search') {
      const ids = docs
        .slice(0, size)
        .filter((d) => !d.title.toLowerCase().includes(query) && editor?.id !== d.id)
        .map((d) => d.head_rev_id);
      if (ids.length) {
        guard();
        const rows = await select<{ id: number; content: string }[]>((db) =>
          db.from('doc_revisions').select('id,content').in('id', ids),
        );
        for (const r of rows) bodies.set(r.id, r.content);
      }
    }
    for (const d of docs.slice(0, size)) {
      guard();
      const item = { id: d.id, title: d.title, rev: d.head_rev_no, kind: d.kind };
      if (req.action === 'list' || d.title.toLowerCase().includes(query)) {
        items.push(item);
        record(d.title);
        continue;
      }
      const bodyValue = bodies.get(d.head_rev_id);
      const s =
        bodyValue === undefined
          ? await snapshot(d, 'head')
          : { id: d.id, title: d.title, base: d.head_rev_no, content: bodyValue };
      const body = text(d, s);
      const pos = body.toLowerCase().indexOf(query);
      if (pos >= 0) {
        items.push({ ...item, excerpt: body.slice(Math.max(0, pos - 80), pos + 160) });
        record(d.title);
      }
    }
    return { items, next: docs.length > size ? docs[size - 1].id : null };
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
  const book = decodeBook(s.content);
  let end = Math.min(skip + 18000, body.length);
  const chapters = book?.chapters.map((c, i) => ({
    chapter: i + 1,
    title: c.title,
    memo: c.memo.slice(0, 200),
    scenes: c.scenes.map((x, j) => ({ scene: j + 1, title: x.title, memo: x.memo.slice(0, 200) })),
  }));
  const outline = chapters && JSON.stringify(chapters).length <= 12000 ? chapters : undefined;
  if (end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1])) end--;
  return {
    id: s.id,
    title: s.title,
    rev: s.base,
    kind: d.kind,
    ...(book ? { scenario: true, bookMemo: book.memo.slice(0, 300), chapters: outline } : {}),
    content: body.slice(skip, end),
    next: end < body.length ? end : null,
  };
}

async function commentWarning(id: number, before: string, after: string) {
  const rows = await select<{ anchor: unknown }[]>((db) =>
    db.from('v_doc_comments').select('anchor').eq('document_id', id),
  ).catch(() => null);
  if (!Array.isArray(rows)) return '댓글 위치를 확인할 수 없습니다.';
  const normalize = (s: string) => readable(s).replace(/[\s*_~\x60]/g, '');
  const prev = normalize(before),
    next = normalize(after);
  const lost = rows.some((r) => {
    const a = asTextAnchor(r.anchor);
    if (!a) return false;
    const q = normalize(a.quote);
    return !!q && prev.split(q).length > next.split(q).length;
  });
  return lost ? '댓글이 달린 구절이 사라졌습니다. 이전 버전에서 댓글을 확인하세요.' : undefined;
}
const busy = new Set<number>();
export async function saveEdit(
  uid: string,
  ai: string,
  edit: Edit,
  base: Snapshot,
  guard: () => void,
  undo?: Change & { prior: Draft; saved: Draft },
  confirm?: (reason: string) => Promise<boolean>,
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
    if (undo && undo.rev > d.head_rev_no) throw Error(conflict);
    const current = editor?.id === id ? editor : undefined;
    const next = undo
      ? {
          ...revert(undo.saved, undo.prior, base),
          offset: 0,
          scene: undefined,
          changes: undo.changes.map(({ before, after, label }) => ({ before: after, after: before, label })),
          deletion: '',
        }
      : applyBatch(base, edit);
    if (!undo) {
      const lost = lostReferences(
        base.title + '\n' + readable(base.content),
        next.title + '\n' + readable(next.content),
      );
      if (lost && edit.removeReferences !== true)
        throw new InvalidEdit('이미지·첨부·링크가 사라집니다. 참조를 모두 원래대로 보존하세요.');
      if (lost || next.deletion) {
        const reason = [lost && '이미지·첨부 또는 링크', next.deletion].filter(Boolean).join(', ');
        if (!(await confirm?.(base.title + '에서 ' + reason + ' 삭제를 요청하셨나요?')))
          throw Error('삭제하지 않았습니다.');
      }
    }
    const warning = await commentWarning(id, base.content, next.content);
    if (new TextEncoder().encode(next.content).length > 1048576) throw Error('문서 크기 제한을 넘었습니다.');
    guard();
    const original = await snapshot(d, base.base);
    if (!current) {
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
      p_title: next.title,
      p_content: next.content,
      p_change_note: (undo ? 'AI 수정 되돌리기 · ' : 'AI 수정 · ') + ai,
    }).catch(() => {
      throw Error(conflict);
    });
    const change: Change = {
      id,
      warning,
      changes: next.changes,
      localBase: original.title !== base.title || original.content !== base.content,
      prior: { title: base.title, content: base.content },
      saved: { title: next.title, content: next.content },
      base: base.base,
      rev: result.rev_no,
      offset: next.offset,
      title: next.title,
      scene: next.scene ?? decodeBook(next.content)?.chapters[0]?.scenes[0].id,
    };
    if (live && editor?.id === id)
      editor.saved({ ...base, title: next.title, base: result.rev_no, content: next.content }, change, base);
    emitAppEvent({ type: 'doc:saved', docId: id, revNo: result.rev_no });
    return change;
  } finally {
    if (token) await rpc('release_edit_lease', { p_document_id: id, p_token: token }).catch(() => {});
    busy.delete(id);
  }
}
export async function undoEdit(uid: string, ai: string, c: Change, guard: () => void) {
  const d = await head(c.id);
  const s = await snapshot(d, 'head');
  const prior = c.prior ?? (await snapshot(d, c.base));
  const saved = c.saved ?? (await snapshot(d, c.rev));
  return saveEdit(uid, ai, { id: c.id }, s, guard, { ...c, prior, saved });
}
