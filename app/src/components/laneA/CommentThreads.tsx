import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { rpc } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { useComments, useMembers } from '../../lib/queries/laneA';
import type { CommentRow, CommentTarget } from '../../lib/types';
import { ErrorBox, Loading, useAsk, useRun } from '../ui';
import { Badge, Button, Card, EmptyState } from '../ui/index';
import { MentionInput, MentionText, decodeMentions, encodeMentions } from '../../v3/Mention';
import { useAiMembers, withAi } from '../../v050/useAiMembers';

export function CommentThreads({ target, id, owner, readOnly = false }: {
  target: CommentTarget; id: number; owner?: string; readOnly?: boolean;
}) {
  const { offline, canParticipate, canEdit, isAdmin, profile } = useAuth();
  const canWrite = canParticipate && !readOnly;
  const comments = useComments(target, id);
  const members = useMembers(canWrite);
  const run = useRun();
  const ask = useAsk();
  const { hash } = useLocation();
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<'comment' | 'question'>('comment');
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const aiMembers = useAiMembers();
  const mentionable = withAi(members.data ?? [], aiMembers.data);

  useEffect(() => {
    if (comments.data && /^#comment-\d+$/.test(hash)) {
      document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: 'center' });
    }
  }, [hash, comments.data]);

  if (offline) return null;
  const rows = comments.data ?? [];
  const roots = rows.filter((row) => row.parent_id === null && (!row.deleted_at || rows.some((reply) => reply.parent_id === row.id && !reply.deleted_at)));
  const save = async () => {
    if (pending || !body.trim() || !canWrite) return;
    setPending(true);
    try {
      const added = await run(() => rpc<number>('add_comment', {
        p_target_type: target, p_target_id: id, p_body: encodeMentions(body, mentionable, picks), p_kind: replyTo ? 'comment' : kind,
        p_parent_id: replyTo, p_anchor: null,
      }));
      if (added !== undefined) { setBody(''); setPicks({}); setReplyTo(null); await comments.refetch(); }
    } finally { setPending(false); }
  };
  const change = async (row: CommentRow, action: 'edit' | 'delete' | 'resolve') => {
    if (action === 'edit') {
      const decoded = decodeMentions(row.body);
      const answer = await ask({ title: '댓글 수정', fields: [
        { name: 'body', label: '내용 (@이름은 멘션으로 저장됩니다)', type: 'textarea', initial: decoded.text, required: true },
      ] });
      if (!answer) return;
      await run(() => rpc('edit_comment', { p_id: row.id, p_body: encodeMentions(String(answer.body), mentionable, decoded.picked) }));
    } else if (action === 'delete') {
      if (!await ask({ title: '댓글 삭제', message: '이 댓글을 삭제할까요?', danger: true })) return;
      await run(() => rpc('delete_comment', { p_id: row.id }));
    } else {
      await run(() => rpc('set_comment_resolved', { p_id: row.id, p_resolved: row.resolved_at === null }));
    }
    await comments.refetch();
  };
  const display = (row: CommentRow, isRoot: boolean) => {
    const own = row.created_by === profile?.id;
    return <article className="a-comment" id={`comment-${row.id}`} key={row.id}>
      <header className="row gap wrap"><strong>{row.author_name}</strong>
        <span className="muted small">{fmtDateTime(row.created_at)}{row.edited_at && ' · 수정됨'}</span>
        {row.kind === 'question' && <Badge tone={row.resolved_at ? 'ok' : 'warn'}>{row.resolved_at ? '해결됨' : '질문'}</Badge>}
      </header>
      <p>{row.deleted_at ? '삭제된 댓글입니다.' : <MentionText body={row.body} />}</p>
      {canWrite && !row.deleted_at && <div className="row gap wrap">
        {isRoot && <Button onClick={() => setReplyTo(row.id)}>답글</Button>}
        {own && Date.now() - Date.parse(row.created_at) < 900000 && <Button onClick={() => void change(row, 'edit')}>수정</Button>}
        {(own || isAdmin) && <Button onClick={() => void change(row, 'delete')}>삭제</Button>}
        {isRoot && row.kind === 'question' && (own || canEdit || owner === profile?.id) &&
          <Button onClick={() => void change(row, 'resolve')}>{row.resolved_at ? '다시 열기' : '해결'}</Button>}
      </div>}
    </article>;
  };

  return <Card className="a-comments">
    <h2>댓글 · Q&amp;A</h2>
    {comments.isPending && <Loading />}
    {comments.error && <ErrorBox error={comments.error} />}
    {comments.isSuccess && roots.length === 0 && <EmptyState>댓글이 없습니다.</EmptyState>}
    {roots.map((root) => <div key={root.id}>
      {display(root, true)}
      <div className="a-replies">{rows.filter((row) => row.parent_id === root.id && !row.deleted_at).map((row) => display(row, false))}</div>
    </div>)}
    {canWrite && <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {replyTo ? <p>댓글 #{replyTo}에 답글 <Button onClick={() => setReplyTo(null)}>취소</Button></p> :
        <label className="field">종류 <select value={kind} onChange={(event) => setKind(event.target.value === 'question' ? 'question' : 'comment')}>
          <option value="comment">댓글</option><option value="question">질문</option>
        </select></label>}
      <label className="field"><span>내용 <small className="muted">@이름을 입력하면 팀원을 멘션할 수 있습니다</small></span>
        <MentionInput label="댓글 내용" rows={3} maxLength={4000} value={body} onChange={setBody} members={mentionable}
          picked={picks} onPick={setPicks} onSubmit={() => void save()} placeholder="댓글을 입력하세요. Ctrl+Enter로 등록" />
      </label>
      <div className="row gap wrap">
        <Button type="submit" variant="primary" disabled={pending || !body.trim()}>{replyTo ? '답글 등록' : '등록'}</Button>
      </div>
    </form>}
  </Card>;
}
