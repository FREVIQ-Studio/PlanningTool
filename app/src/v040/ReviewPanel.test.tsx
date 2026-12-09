// v0.4.0 #2 리비전 검토 요청·승인, 확정 전 경고
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RevisionReview } from '../lib/queries/v040';
import type { DocumentRow, Revision } from '../lib/types';

const h = vi.hoisted(() => ({ reviews: [] as unknown[], ask: vi.fn(), rpc: vi.fn(), refresh: vi.fn() }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: 'rv' }, canEdit: false, canParticipate: true, offline: false }) }));
vi.mock('../lib/queries', () => ({ useRefresh: () => h.refresh }));
vi.mock('../lib/queries/laneB', () => ({ useMembers: () => ({ data: [] }) }));
vi.mock('../lib/api', () => ({ rpc: h.rpc, select: vi.fn() }));
vi.mock('../lib/queries/v040', async (orig) => ({
  ...(await orig<typeof import('../lib/queries/v040')>()),
  useRevisionReviews: () => ({ data: h.reviews, isSuccess: true, error: null }),
}));
vi.mock('../components/ui', async (orig) => ({
  ...(await orig<typeof import('../components/ui')>()),
  useAsk: () => h.ask,
  useRun: () => async (fn: () => Promise<unknown>) => { await fn(); return true; },
}));

import { ReviewPanel } from './ReviewPanel';
import { summarizeChecks } from '../lib/queries/v040';
import { PublishWarnings } from '../components/PublishConfirm';

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const review = (p: Partial<RevisionReview>): RevisionReview => ({
  id: 1, revision_id: 30, document_id: 3, reviewer_id: 'rv', discipline: 'dev', state: 'pending', request_note: '구현 가능?',
  decision_note: null, due_date: null, requested_by: 'ed', requested_at: '2026-12-01T00:00:00Z', decided_at: null,
  reviewer_name: '개발자', requested_by_name: '기획자', rev_no: 3, version_no: null, document_title: '전투', is_head: true, ...p,
});
const doc = { id: 3, latest_published_rev_id: 20, latest_version_no: 1, deleted_at: null } as DocumentRow;
const rev = { id: 30, rev_no: 3, version_no: null } as Revision;

describe('확정 전 확인', () => {
  it('이 리비전의 검토만 세고 취소는 뺀다', () => {
    const c = summarizeChecks([{ id: 1, target_id: 30, body: '?', created_at: '' }], [
      review({ state: 'pending', reviewer_name: '가' }), review({ id: 2, state: 'changes_requested', reviewer_name: '나' }),
      review({ id: 3, state: 'canceled', reviewer_name: '다' }), review({ id: 4, revision_id: 20, state: 'approved', reviewer_name: '라' }),
    ], 30);
    expect(c).toEqual({ openQuestions: 1, pending: ['가'], changesRequested: ['나'], approved: [] });
  });
  it('미해결 질문·수정 요청이 있으면 경고를 보이되 막지는 않는다', () => {
    render(<PublishWarnings checks={{ openQuestions: 2, pending: [], changesRequested: ['나'], approved: ['가'] }} />);
    expect(screen.getByRole('alert').textContent).toContain('미해결 질문 2개');
    expect(screen.getByText(/확정은 그대로 할 수 있습니다/)).toBeTruthy();
  });
  it('확인할 것이 없으면 아무것도 보이지 않는다', () => {
    const { container } = render(<PublishWarnings checks={{ openQuestions: 0, pending: [], changesRequested: [], approved: [] }} />);
    expect(container.textContent).toBe('');
  });
});

describe('검토 패널', () => {
  it('검토자는 승인·수정 요청을 남긴다', async () => {
    h.reviews = [review({})];
    h.ask.mockResolvedValueOnce({ note: '쿨다운 정의 필요' });
    render(<MemoryRouter><ReviewPanel doc={doc} revision={rev} /></MemoryRouter>);
    expect(screen.getByText('검토 대기')).toBeTruthy();
    expect(screen.getByText('요청: 구현 가능?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '수정 요청' }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('decide_revision_review', { p_review_id: 1, p_state: 'changes_requested', p_note: '쿨다운 정의 필요' }));
    expect(h.refresh).toHaveBeenCalledWith('revision');
    expect(screen.getByRole('link', { name: /비교하며 검토/ }).getAttribute('href')).toBe('/docs/3/diff?a=20&b=30');
  });
  it('확정된 리비전에서는 결정 버튼이 없다', () => {
    h.reviews = [review({ revision_id: 30, state: 'approved' })];
    render(<MemoryRouter><ReviewPanel doc={doc} revision={{ ...rev, version_no: 2 }} /></MemoryRouter>);
    expect(screen.getByText('승인')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '승인' })).toBeNull();
  });
});
