import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { CheckCircle2, CircleHelp, MessageSquareReply, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { rpc } from '../../lib/api';
import { useComments, useMembers } from '../../lib/queries/laneA';
import type { CommentRow, CommentTarget } from '../../lib/types';
import { ErrorBox, Loading, useAsk, useRun } from '../ui';
import { Badge, Card, EmptyState } from '../ui/index';
import { decodeMentions, encodeMentions } from '../../v3/Mention';
import { useAiMembers, withAi } from '../../v050/useAiMembers';
import { Composer } from '../../v055/Composer';
import { MessageList, type Message, type MessageAction, type Thread } from '../../v055/MessageList';
import { shortName } from '../../v055/names';
import { CommentQuote, DraftQuote, useTextComments } from '../../docs/textComments';

const EDIT_WINDOW_MS = 900000;

// v0.5.5: 슬랙 방식 목록·입력창. 답글은 스레드로 접고 펴며, 수정은 그 자리에서 한다.
export function CommentThreads({ target, id, owner, readOnly = false, targetName }: {
  target: CommentTarget; id: number; owner?: string; readOnly?: boolean; targetName?: string;
}) {
  const { offline, canParticipate, canEdit, isAdmin, profile } = useAuth();
  const canWrite = canParticipate && !readOnly;
  const comments = useComments(target, id);
  const members = useMembers(canWrite);
  const run = useRun();
  const ask = useAsk();
  const { hash } = useLocation();
  const [body, setBody] = useState('');
  const [question, setQuestion] = useState(false);
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [replyPicks, setReplyPicks] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ id: number; body: string; picks: Record<string, string> } | null>(null);
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [pending, setPending] = useState(false);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const aiMembers = useAiMembers();
  const mentionable = withAi(members.data ?? [], aiMembers.data);

  // 구절 댓글: 본문에서 글을 고르면 입력창에 인용이 붙고 커서가 온다
  const textComments = useTextComments();
  const quote = target === 'revision' ? textComments?.draft ?? null : null;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!quote) return;
    const el = box.current?.querySelector('textarea');
    el?.focus({ preventScroll: true });
    box.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [quote]);

  const rows = comments.data ?? [];
  // 알림 링크(#comment-N)가 답글을 가리키면 그 스레드를 펴고 보이게 스크롤한다
  useEffect(() => {
    if (!comments.data || !/^#comment-\d+$/.test(hash)) return;
    const hit = comments.data.find((row) => row.id === Number(hash.slice(9)));
    if (hit?.parent_id) setOpen((prev) => (prev.has(hit.parent_id!) ? prev : new Set(prev).add(hit.parent_id!)));
    requestAnimationFrame(() => document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: 'center' }));
  }, [hash, comments.data]);

  if (offline) return null;
  const roots = rows.filter((row) => row.parent_id === null && (!row.deleted_at || rows.some((reply) => reply.parent_id === row.id && !reply.deleted_at)));
  const byId = new Map(rows.map((row) => [row.id, row]));

  const toMessage = (row: CommentRow, isRoot: boolean): Message => ({
    id: row.id, authorId: row.created_by, authorName: row.author_name, createdAt: row.created_at, editedAt: row.edited_at,
    lead: isRoot && row.anchor ? <CommentQuote anchor={row.anchor} /> : undefined,
    body: row.body, deleted: Boolean(row.deleted_at), question: isRoot && row.kind === 'question',
    badge: isRoot && row.kind === 'question' && !row.deleted_at
      ? <Badge tone={row.resolved_at ? 'ok' : 'warn'}>{row.resolved_at ? '해결됨' : '질문'}</Badge> : undefined,
  });
  const threads: Thread[] = roots.map((root) => ({
    root: toMessage(root, true),
    replies: rows.filter((row) => row.parent_id === root.id && !row.deleted_at).map((row) => toMessage(row, false)),
  }));

  const add = async (text: string, mentionPicks: Record<string, string>, parent: number | null) => {
    if (pending || !text.trim() || !canWrite) return false;
    setPending(true);
    try {
      const encoded = encodeMentions(text, mentionable, mentionPicks);
      const kind = parent || !question ? 'comment' : 'question';
      const added = await run(() => (!parent && quote
        ? rpc<number>('add_comment_v2', { p: { target_type: target, target_id: id, body: encoded, kind, anchor: quote } })
        : rpc<number>('add_comment', { p_target_type: target, p_target_id: id, p_body: encoded, p_kind: kind, p_parent_id: parent, p_anchor: null })));
      if (added === undefined) return false;
      await comments.refetch();
      return true;
    } finally { setPending(false); }
  };
  const save = async () => {
    if (await add(body, picks, null)) { setBody(''); setPicks({}); setQuestion(false); textComments?.setDraft(null); }
  };
  const saveReply = async () => {
    if (replyTo === null) return;
    if (await add(replyBody, replyPicks, replyTo)) { setReplyBody(''); setReplyPicks({}); }
  };
  const saveEdit = async () => {
    if (!editing || pending || !editing.body.trim()) return;
    setPending(true);
    try {
      const done = await run(() => rpc('edit_comment', { p_id: editing.id, p_body: encodeMentions(editing.body, mentionable, editing.picks) }));
      if (done !== undefined) { setEditing(null); await comments.refetch(); }
    } finally { setPending(false); }
  };
  const remove = async (row: CommentRow) => {
    if (!await ask({ title: '댓글 삭제', message: '이 댓글을 삭제할까요?', danger: true })) return;
    await run(() => rpc('delete_comment', { p_id: row.id }));
    await comments.refetch();
  };
  const resolve = async (row: CommentRow) => {
    await run(() => rpc('set_comment_resolved', { p_id: row.id, p_resolved: row.resolved_at === null }));
    await comments.refetch();
  };
  const startReply = (rootId: number) => {
    setOpen((prev) => new Set(prev).add(rootId));
    if (replyTo !== rootId) { setReplyTo(rootId); setReplyBody(''); setReplyPicks({}); }
  };
  const toggle = (rootId: number) => {
    const closing = open.has(rootId);
    setOpen((prev) => { const next = new Set(prev); if (closing) next.delete(rootId); else next.add(rootId); return next; });
    if (closing && replyTo === rootId) setReplyTo(null);
  };

  const actions = (msg: Message, isRoot: boolean): MessageAction[] => {
    const row = byId.get(msg.id);
    if (!canWrite || !row || row.deleted_at) return [];
    const own = row.created_by === profile?.id;
    const list: MessageAction[] = [];
    if (isRoot) list.push({ key: 'reply', label: '스레드에 답글', icon: <MessageSquareReply size={15} />, onClick: () => startReply(row.id) });
    if (isRoot && row.kind === 'question' && (own || canEdit || owner === profile?.id)) {
      list.push(row.resolved_at
        ? { key: 'reopen', label: '다시 열기', icon: <RotateCcw size={15} />, onClick: () => void resolve(row) }
        : { key: 'resolve', label: '해결로 표시', icon: <CheckCircle2 size={15} />, onClick: () => void resolve(row) });
    }
    if (own && Date.now() - Date.parse(row.created_at) < EDIT_WINDOW_MS) {
      list.push({ key: 'edit', label: '수정', icon: <Pencil size={15} />, onClick: () => {
        const decoded = decodeMentions(row.body);
        setEditing({ id: row.id, body: decoded.text, picks: decoded.picked });
      } });
    }
    if (own || isAdmin) list.push({ key: 'delete', label: '삭제', icon: <Trash2 size={15} />, danger: true, onClick: () => void remove(row) });
    return list;
  };

  const name = shortName(targetName, target === 'item' ? '이 항목' : target === 'issue' ? '이 이슈' : '이 기획서');
  return <Card className="a-comments v055-comments">
    <h2>댓글 · Q&amp;A</h2>
    {comments.isPending && <Loading />}
    {comments.error && <ErrorBox error={comments.error} />}
    {comments.isSuccess && <MessageList
      threads={threads}
      actions={actions}
      openThreads={open}
      onToggleThread={toggle}
      editingId={editing?.id ?? null}
      renderEditor={() => editing && <Composer compact autoFocus label="댓글 수정" value={editing.body}
        onChange={(v) => setEditing((e) => (e ? { ...e, body: v } : e))} members={mentionable} picked={editing.picks}
        onPick={(p) => setEditing((e) => (e ? { ...e, picks: p } : e))} placeholder="댓글 수정" pending={pending}
        onSubmit={() => void saveEdit()} onCancel={() => setEditing(null)} submitLabel="저장" />}
      threadFooter={(rootId) => canWrite && replyTo === rootId && <Composer compact autoFocus label="답글 내용" value={replyBody}
        onChange={setReplyBody} members={mentionable} picked={replyPicks} onPick={setReplyPicks} pending={pending}
        placeholder="답글 남기기…" onSubmit={() => void saveReply()} onCancel={() => setReplyTo(null)} />}
      empty={<EmptyState>아직 댓글이 없습니다. 첫 댓글을 남겨 보세요.</EmptyState>}
    />}
    {canWrite && <div ref={box}><Composer
      header={quote ? <DraftQuote /> : undefined}
      label="댓글 내용"
      value={body}
      onChange={setBody}
      members={mentionable}
      picked={picks}
      onPick={setPicks}
      pending={pending}
      onSubmit={() => void save()}
      placeholder={quote ? '고른 글에 댓글 남기기' : question ? `${name}에 질문 남기기` : `${name}에 댓글 남기기`}
      extra={<button type="button" className="v055-tool v055-chip" aria-pressed={question} title="질문으로 올리면 해결 여부를 표시할 수 있습니다"
        onMouseDown={(e) => e.preventDefault()} onClick={() => setQuestion((v) => !v)}><CircleHelp size={15} /> 질문</button>}
    /></div>}
  </Card>;
}
