// 리비전 검토 요청·승인 (v0.4.0). 초안 리비전에 검토자(기획·개발·아트)를 지정하고 승인/수정 요청과 의견을 남긴다.
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { PROFILE_DISCIPLINE, fmtDate, fmtDateTime } from '../lib/format';
import { useRefresh } from '../lib/queries';
import { useMembers } from '../lib/queries/laneB';
import { REVIEW_STATE_LABEL, useRevisionReviews, type RevisionReview, type ReviewState } from '../lib/queries/v040';
import type { DocumentRow, ProfileDiscipline, Revision } from '../lib/types';
import { ErrorBox, useAsk, useRun } from '../components/ui';
import { Badge, Button, Card, EmptyState } from '../components/ui/index';

const TONE: Record<ReviewState, 'warn' | 'ok' | 'danger' | 'neutral'> = {
  pending: 'warn', approved: 'ok', changes_requested: 'danger', canceled: 'neutral',
};

export function useRequestReview() {
  const ask = useAsk();
  const run = useRun();
  const refresh = useRefresh();
  const members = useMembers();
  const { profile } = useAuth();
  return async (revision: Pick<Revision, 'id' | 'rev_no'>, already: string[] = []) => {
    const people = (members.data ?? []).filter((m) => m.status === 'active' && !m.is_ai && m.id !== profile?.id)
      .sort((a, b) => (a.discipline ?? 'z').localeCompare(b.discipline ?? 'z') || a.display_name.localeCompare(b.display_name));
    if (!people.length) { await ask({ title: '검토 요청', message: '검토를 맡길 다른 팀원이 없습니다.' }); return false; }
    const r = await ask({
      title: `r${revision.rev_no} 검토 요청`,
      message: '검토자를 고르세요. 검토자는 알림을 받고 "내 할 일·검토함"에서 승인 또는 수정 요청을 남깁니다.',
      confirm: '요청',
      fields: [
        ...people.map((m) => ({ name: `u:${m.id}`, type: 'checkbox' as const, initial: already.includes(m.id),
          label: `${m.display_name}${m.discipline ? ` · ${PROFILE_DISCIPLINE[m.discipline as ProfileDiscipline] ?? m.discipline}` : ''}` })),
        { name: 'note', label: '요청 메모 (선택, 무엇을 봐 달라는지)', type: 'textarea' as const },
        { name: 'due', label: '검토 마감 (선택)', type: 'date' as const },
      ],
    });
    if (!r) return false;
    const ids = Object.entries(r).filter(([k, v]) => k.startsWith('u:') && v === true).map(([k]) => k.slice(2));
    if (!ids.length) { await ask({ title: '검토 요청', message: '검토자를 한 명 이상 고르세요.' }); return false; }
    const n = await run(() => rpc<number>('request_revision_review', { p: {
      revision_id: revision.id, reviewer_ids: ids, note: String(r.note ?? '').trim() || null, due_date: r.due || null,
    } }), '검토를 요청했습니다.');
    if (n !== undefined) void refresh('revision');
    return n !== undefined;
  };
}

export function ReviewPanel({ doc, revision, compact = false }: { doc: DocumentRow; revision: Revision; compact?: boolean }) {
  const { profile, canEdit, canParticipate, offline } = useAuth();
  const reviews = useRevisionReviews(doc.id, !offline);
  const request = useRequestReview();
  const ask = useAsk();
  const run = useRun();
  const refresh = useRefresh();
  if (offline) return null;
  const mine = (reviews.data ?? []).filter((r) => r.revision_id === revision.id && r.state !== 'canceled');
  const earlier = (reviews.data ?? []).filter((r) => r.revision_id !== revision.id && r.state !== 'canceled' && r.rev_no < revision.rev_no);
  const lastEarlier = earlier.length ? Math.max(...earlier.map((r) => r.rev_no)) : null;
  const draft = revision.version_no === null;

  const decide = async (review: RevisionReview, state: 'approved' | 'changes_requested') => {
    const r = await ask({
      title: state === 'approved' ? `r${revision.rev_no} 승인` : `r${revision.rev_no} 수정 요청`,
      confirm: state === 'approved' ? '승인' : '수정 요청',
      fields: [{ name: 'note', label: state === 'approved' ? '의견 (선택)' : '무엇을 고쳐야 하나요?', type: 'textarea', required: state !== 'approved' }],
    });
    if (!r) return;
    const ok = await run(() => rpc('decide_revision_review', { p_review_id: review.id, p_state: state, p_note: String(r.note ?? '') }),
      state === 'approved' ? '승인했습니다.' : '수정 요청을 남겼습니다.');
    if (ok !== undefined) void refresh('revision');
  };
  const cancel = async (review: RevisionReview) => {
    const ok = await run(() => rpc('cancel_revision_review', { p_review_id: review.id }), '검토 요청을 취소했습니다.');
    if (ok !== undefined) void refresh('revision');
  };

  return <Card>
    <div className="page-head">
      <h2>검토 r{revision.rev_no}</h2>
      {canEdit && draft && <Button onClick={() => void request(revision, mine.map((r) => r.reviewer_id))}>검토 요청</Button>}
    </div>
    {reviews.error && <ErrorBox error={reviews.error} />}
    {reviews.isSuccess && mine.length === 0 && <EmptyState>{draft ? '아직 검토 요청이 없습니다.' : '이 리비전에는 검토 기록이 없습니다.'}</EmptyState>}
    {mine.length > 0 && <ul className="v040-review-list">{mine.map((r) => <li key={r.id}>
      <Badge tone={TONE[r.state]}>{REVIEW_STATE_LABEL[r.state]}</Badge>
      <strong>{r.reviewer_name ?? '팀원'}</strong>
      {r.discipline && <span className="muted small">{PROFILE_DISCIPLINE[r.discipline as ProfileDiscipline] ?? r.discipline}</span>}
      {r.due_date && r.state === 'pending' && <span className="muted small">마감 {fmtDate(r.due_date)}</span>}
      {r.decided_at && <span className="muted small">{fmtDateTime(r.decided_at)}</span>}
      {draft && canParticipate && r.reviewer_id === profile?.id && r.state !== 'approved' && <>
        <Button variant="primary" onClick={() => void decide(r, 'approved')}>승인</Button>
        {r.state === 'pending' && <Button onClick={() => void decide(r, 'changes_requested')}>수정 요청</Button>}
      </>}
      {draft && r.state === 'pending' && (r.requested_by === profile?.id || canEdit) && <Button onClick={() => void cancel(r)}>취소</Button>}
      {r.request_note && !compact && <span className="v040-review-note">요청: {r.request_note}</span>}
      {r.decision_note && <span className="v040-review-note">의견: {r.decision_note}</span>}
    </li>)}</ul>}
    {draft && doc.latest_published_rev_id && !compact &&
      <p className="small"><Link to={`/docs/${doc.id}/diff?a=${doc.latest_published_rev_id}&b=${revision.id}`}>확정본 v{doc.latest_version_no}과 비교하며 검토</Link></p>}
    {lastEarlier !== null && !compact && <p className="muted small">이전 리비전 r{lastEarlier} 검토: {earlier.filter((r) => r.rev_no === lastEarlier)
      .map((r) => `${r.reviewer_name ?? '팀원'} ${REVIEW_STATE_LABEL[r.state]}`).join(', ')}. 새 리비전에는 다시 요청하세요.</p>}
  </Card>;
}
