// 구절 댓글: 본문에서 글을 골라 댓글을 달고, 댓글과 본문 위치를 오간다.
// 강조는 CSS Custom Highlight API로 그려 본문 DOM을 바꾸지 않는다.
// 서버에 v_doc_comments가 없으면(구버전 서버) 이 기능만 숨긴다.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { MessageSquarePlus, TextQuote, X } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { ApiError, select } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { useComments } from '../lib/queries/laneA';
import { asTextAnchor, findAnchor, makeAnchor, type TextAnchor } from '../lib/textAnchor';
import type { CommentRow, DocumentRow, Revision } from '../lib/types';
import { Card } from '../components/ui/index';
import { useToast } from '../components/ui';
import { RichText } from '../v055/richText';
import { openAncestors } from './DocToc';
import { bodyRoot, collectText, fromRange, toRange } from './domText';
import './textComments.css';

export interface DocCommentRow extends CommentRow { document_id: number; rev_no: number; version_no: number | null }

/** 이 기획서 모든 리비전의 댓글. 구버전 서버면 null */
function useDocComments(docId: number, on: boolean) {
  return useQuery({
    queryKey: ['comments', 'doc', docId], enabled: on, staleTime: 30_000,
    queryFn: async () => {
      try {
        return await select<DocCommentRow[]>((s) => s.from('v_doc_comments').select('*').eq('document_id', docId).order('id'));
      } catch (e) {
        if (e instanceof ApiError && ['PGRST205', '42P01'].includes(e.code)) return null;
        throw e;
      }
    },
  });
}

interface Ctx {
  supported: boolean;
  draft: TextAnchor | null;
  setDraft: (a: TextAnchor | null) => void;
  /** 본문의 구절로 가서 강조한다. 못 찾으면 false */
  jump: (a: TextAnchor) => boolean;
  has: (a: TextAnchor) => boolean;
  prior: DocCommentRow[];
}
const TextCommentCtx = createContext<Ctx | null>(null);
export const useTextComments = () => useContext(TextCommentCtx);

const MARK = 'doc-comment', ACTIVE = 'doc-comment-active';
const paint = (name: string, ranges: Range[]) => {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return;
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges)); else CSS.highlights.delete(name);
};

export function TextComments({ doc, revision, children }: { doc: DocumentRow; revision: Revision; children: ReactNode }) {
  const { offline } = useAuth();
  const on = !offline && doc.kind !== 'canvas';
  return on ? <Provider key={revision.id} doc={doc} revision={revision}>{children}</Provider> : <>{children}</>;
}

function Provider({ doc, revision, children }: { doc: DocumentRow; revision: Revision; children: ReactNode }) {
  const all = useDocComments(doc.id, true);
  const [draft, setDraft] = useState<TextAnchor | null>(null);
  const [focus, setFocus] = useState<TextAnchor | null>(null);
  const locate = useCallback((a: TextAnchor) => {
    const root = bodyRoot(document.querySelector<HTMLElement>('.doc-cmt-layer'));
    if (!root) return null;
    const t = collectText(root);
    const hit = findAnchor(t.text, a);
    return hit && toRange(t, hit.start, hit.end);
  }, []);
  const jump = useCallback((a: TextAnchor) => {
    const range = locate(a);
    const el = range?.startContainer.parentElement;
    if (!range || !el) return false;
    openAncestors(el);
    setFocus({ ...a });
    el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    return true;
  }, [locate]);
  const prior = useMemo(() => (all.data ?? []).filter((c) => c.rev_no < revision.rev_no), [all.data, revision.rev_no]);
  const value = useMemo<Ctx>(() => ({ supported: !!all.data, draft, setDraft, jump, has: (a) => !!locate(a), prior }),
    [all.data, draft, jump, locate, prior]);
  return <TextCommentCtx.Provider value={value}>
    <FocusCtx.Provider value={focus}>{children}</FocusCtx.Provider>
  </TextCommentCtx.Provider>;
}
const FocusCtx = createContext<TextAnchor | null>(null);

/** 본문을 감싸 강조를 그리고, 글을 고르면 "댓글" 단추를 띄운다 */
export function TextCommentLayer({ doc, revision, children }: { doc: DocumentRow; revision: Revision; children: ReactNode }) {
  const ctx = useTextComments();
  return ctx ? <Layer ctx={ctx} doc={doc} revision={revision}>{children}</Layer> : <>{children}</>;
}

function Layer({ ctx, doc, revision, children }: { ctx: Ctx; doc: DocumentRow; revision: Revision; children: ReactNode }) {
  const { canParticipate } = useAuth();
  const host = useRef<HTMLDivElement>(null);
  const focus = useContext(FocusCtx);
  const comments = useComments('revision', revision.id);
  const canWrite = ctx.supported && canParticipate && !doc.deleted_at;
  const marks = useRef<Array<{ id: number; range: Range }>>([]);
  const [pick, setPick] = useState<{ x: number; y: number; anchor: TextAnchor | null } | null>(null);
  const { setDraft, draft } = ctx;

  // 해결된 질문은 칠하지 않는다(댓글에서 누르면 그때 강조한다)
  const anchors = useMemo(() => (comments.data ?? []).filter((c) => !c.deleted_at && !c.resolved_at)
    .flatMap((c) => { const a = asTextAnchor(c.anchor); return a ? [{ id: c.id, a }] : []; }), [comments.data]);

  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = 0;
      const root = bodyRoot(host.current);
      if (!root) return;
      const t = collectText(root);
      const find = (a: TextAnchor) => { const hit = findAnchor(t.text, a); return hit && toRange(t, hit.start, hit.end); };
      marks.current = anchors.flatMap(({ id, a }) => { const range = find(a); return range ? [{ id, range }] : []; });
      paint(MARK, marks.current.map((m) => m.range));
      const active = [draft ?? focus].flatMap((a) => (a && find(a)) || []);
      paint(ACTIVE, active);
    };
    draw();
    // 본문이 다시 그려지면(첨부·비교 강조) 범위를 새로 잡는다
    const seen = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(draw); });
    if (host.current) seen.observe(host.current, { childList: true, subtree: true });
    return () => { seen.disconnect(); cancelAnimationFrame(frame); paint(MARK, []); paint(ACTIVE, []); };
  }, [anchors, draft, focus]);

  useEffect(() => {
    if (!canWrite) { setPick(null); return; }
    const read = () => {
      const sel = document.getSelection();
      const root = bodyRoot(host.current);
      const range = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
      if (!range || !root || !host.current || !root.contains(range.commonAncestorContainer)) { setPick(null); return; }
      const t = collectText(root);
      const hit = fromRange(t, range);
      if (!hit || !t.text.slice(hit.start, hit.end).trim()) { setPick(null); return; }
      const rects = range.getClientRects?.();
      const last = rects?.length ? rects[rects.length - 1] : root.getBoundingClientRect();
      const box = host.current.getBoundingClientRect();
      setPick({ x: Math.min(Math.max(0, last.right - box.left), Math.max(0, box.width - 90)), y: last.bottom - box.top + 6, anchor: makeAnchor(t.text, hit.start, hit.end) });
    };
    document.addEventListener('selectionchange', read);
    return () => document.removeEventListener('selectionchange', read);
  }, [canWrite]);

  const start = () => {
    if (!pick?.anchor) return;
    setDraft(pick.anchor);
    document.getSelection()?.removeAllRanges();
    setPick(null);
  };
  // 강조된 글을 누르면 그 댓글로 간다
  const onClick = (e: MouseEvent) => {
    if ((e.target as Element).closest('a, button, summary') || !(document.getSelection()?.isCollapsed ?? true)) return;
    const hit = marks.current.find((m) => [...(m.range.getClientRects?.() ?? [])]
      .some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
    const el = hit && document.getElementById(`comment-${hit.id}`);
    if (!el) return;
    el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    el.classList.add('doc-cmt-flash');
    setTimeout(() => el.classList.remove('doc-cmt-flash'), 1800);
  };

  return <div className="doc-cmt-layer" ref={host} onClick={onClick}>
    {children}
    {pick && <button type="button" className="doc-cmt-add" style={{ left: pick.x, top: pick.y }} disabled={!pick.anchor}
      title={pick.anchor ? '고른 글에 댓글 달기' : '1,000자까지만 골라 댓글을 달 수 있습니다'}
      onMouseDown={(e) => e.preventDefault()} onClick={start}><MessageSquarePlus size={15} aria-hidden /> 댓글</button>}
  </div>;
}

/** 댓글 위에 보이는 인용. 누르면 본문의 그 위치로 간다 */
export function CommentQuote({ anchor }: { anchor: unknown }) {
  const ctx = useTextComments();
  const toast = useToast();
  const a = asTextAnchor(anchor);
  if (!a) return null;
  return <button type="button" className="doc-cmt-quote" title="본문에서 이 구절 보기"
    onClick={() => { if (!ctx?.jump(a)) toast('본문에서 이 구절을 찾지 못했습니다.', 'err'); }}>{a.quote}</button>;
}

/** 입력창 위: 지금 어느 구절에 쓰는지 */
export function DraftQuote() {
  const ctx = useTextComments();
  if (!ctx?.draft) return null;
  return <span className="doc-cmt-draft"><TextQuote size={14} aria-hidden /><span>{ctx.draft.quote}</span>
    <button type="button" aria-label="구절 빼기" title="구절 빼고 기획서 전체에 댓글" onClick={() => ctx.setDraft(null)}><X size={14} aria-hidden /></button></span>;
}

const revPath = (c: DocCommentRow) => (c.version_no ? `/docs/${c.document_id}/v/${c.version_no}` : `/docs/${c.document_id}?tab=draft&rev=${c.target_id}`);

/** 이전 리비전에 달린 댓글. 지금 본문에 같은 구절이 있으면 그곳으로, 없으면 그 리비전으로 간다 */
export function PriorComments() {
  const ctx = useTextComments();
  const rows = ctx?.prior ?? [];
  const roots = rows.filter((c) => c.parent_id === null && !c.deleted_at).reverse();
  if (!ctx || !roots.length) return null;
  return <Card className="doc-cmt-prior">
    <details>
      <summary>이전 리비전 댓글 {roots.length}개</summary>
      <ul>{roots.map((c) => {
        const a = asTextAnchor(c.anchor);
        const replies = rows.filter((r) => r.parent_id === c.id && !r.deleted_at).length;
        return <li key={c.id}>
          <div className="doc-cmt-prior-head"><b>{c.author_name}</b>
            <span className="doc-cmt-rev">{c.version_no ? `v${c.version_no}` : `r${c.rev_no}`}</span>
            <time dateTime={c.created_at}>{fmtDateTime(c.created_at)}</time>
            {c.kind === 'question' && <span>{c.resolved_at ? '해결됨' : '질문'}</span>}</div>
          {a && <PriorQuote a={a} />}
          <div className="doc-cmt-prior-body"><RichText body={c.body} /></div>
          <Link to={`${revPath(c)}#comment-${c.id}`}>{replies ? `답글 ${replies}개 · ` : ''}그때 본문에서 보기</Link>
        </li>;
      })}</ul>
    </details>
  </Card>;
}

function PriorQuote({ a }: { a: TextAnchor }) {
  const ctx = useTextComments()!;
  const [gone, setGone] = useState(false);
  return <>
    <button type="button" className="doc-cmt-quote" title="지금 본문에서 같은 구절 찾기" disabled={gone} onClick={() => setGone(!ctx.jump(a))}>{a.quote}</button>
    {gone && <span className="small muted" role="status">지금 본문에는 이 구절이 없습니다.</span>}
  </>;
}
