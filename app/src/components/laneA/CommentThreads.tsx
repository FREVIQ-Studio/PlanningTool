import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { rpc } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { useComments, useMembers } from '../../lib/queries/laneA';
import type { CommentRow, CommentTarget } from '../../lib/types';
import { ErrorBox, Loading, useAsk, useRun } from '../ui';
import { Badge, Button, Card, EmptyState } from '../ui/index';

const mention = /@\[([^\]\r\n]{1,200})\]\([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\)/gi;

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
        p_target_type: target, p_target_id: id, p_body: body, p_kind: replyTo ? 'comment' : kind,
        p_parent_id: replyTo, p_anchor: null,
      }));
      if (added !== undefined) { setBody(''); setReplyTo(null); await comments.refetch(); }
    } finally { setPending(false); }
  };
  const change = async (row: CommentRow, action: 'edit' | 'delete' | 'resolve') => {
    if (action === 'edit') {
      const answer = await ask({ title: '댓글 수정', fields: [
        { name: 'body', label: '내용', type: 'textarea', initial: row.body, required: true },
      ] });
      if (!answer) return;
      await run(() => rpc('edit_comment', { p_id: row.id, p_body: answer.body }));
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
      <p>{row.deleted_at ? '삭제된 댓글입니다.' : row.body.replace(mention, '@$1')}</p>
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
      <label className="field">내용<textarea rows={3} maxLength={4000} value={body} onChange={(event) => setBody(event.target.value)} /></label>
      <div className="row gap wrap">
        <select aria-label="팀원 멘션" value="" onChange={(event) => {
          const user = members.data?.find((member) => member.id === event.target.value);
          if (!user) return;
          const name = user.display_name.replace(/[\[\]\r\n]/g, ' ').trim();
          const text = `@[${name || '팀원'}](${user.id}) `;
          if (body.length + text.length + 1 <= 4000) setBody((previous) => previous ? `${previous.trimEnd()} ${text}` : text);
        }}>
          <option value="">@ 팀원 멘션</option>
          {members.data?.map((member) => <option key={member.id} value={member.id}>{member.display_name} ({member.id.slice(0, 8)})</option>)}
        </select>
        <Button type="submit" variant="primary" disabled={pending || !body.trim()}>{replyTo ? '답글 등록' : '등록'}</Button>
      </div>
    </form>}
  </Card>;
}
