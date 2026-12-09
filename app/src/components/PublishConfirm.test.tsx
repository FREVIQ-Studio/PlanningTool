import { render, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import { usePublishConfirm } from './PublishConfirm';

const { ask, refresh, rpc, toast, select, fetchOpenQuestions, fetchRevisionReviews } = vi.hoisted(() => ({ ask: vi.fn(), refresh: vi.fn(), rpc: vi.fn(), toast: vi.fn(), select: vi.fn(), fetchOpenQuestions: vi.fn(), fetchRevisionReviews: vi.fn() }));
vi.mock('./ui', () => ({ useAsk: () => ask, useToast: () => toast }));
vi.mock('../lib/queries', () => ({ useRefresh: () => refresh }));
vi.mock('../lib/api', async (getActual) => ({ ...(await getActual<typeof import('../lib/api')>()), rpc, select }));
vi.mock('../lib/queries/v040', async (getActual) => ({ ...(await getActual<typeof import('../lib/queries/v040')>()), fetchOpenQuestions, fetchRevisionReviews }));
afterEach(() => vi.resetAllMocks());

it('대화상자에서 보고 있던 리비전을 고정하고 PT409에는 다시 조회한다', async () => {
  ask.mockResolvedValueOnce({ reason: '검토 완료' });
  rpc.mockRejectedValueOnce(new ApiError('새 초안이 있습니다.', 'PT409', { head_rev_no: 3 }));
  const { result } = renderHook(() => usePublishConfirm());
  expect(await result.current({ docId: 7, revNo: 2, nextVersion: 1 })).toBe(false);
  expect(rpc).toHaveBeenCalledWith('publish_document', { p_id: 7, p_rev_no: 2, p_publish_note: '검토 완료' });
  expect(refresh).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith('새 초안이 있습니다.', 'err');
});

it('AI 초안은 비교 확인 후에만 확정할 수 있다', async () => {
  ask.mockResolvedValueOnce({ reason: '검토 완료', compared: false });
  const { result } = renderHook(() => usePublishConfirm());
  expect(await result.current({ docId: 7, revNo: 2, nextVersion: 1, ai: true })).toBe(false);
  expect(ask.mock.calls[0][0].fields).toContainEqual(expect.objectContaining({ name: 'compared', required: true }));
  expect(rpc).not.toHaveBeenCalled();
});

it('확정 사유는 선택 사항이다: 비워 두면 null로 확정한다 (v0.3.4)', async () => {
  ask.mockResolvedValueOnce({ reason: '   ' });
  rpc.mockResolvedValueOnce({ version_no: 4 });
  const { result } = renderHook(() => usePublishConfirm());
  expect(await result.current({ docId: 7, revNo: 2, nextVersion: 4 })).toBe(true);
  const reason = ask.mock.calls[0][0].fields.find((f: { name: string }) => f.name === 'reason');
  expect(reason.required).toBeFalsy();
  expect(rpc).toHaveBeenCalledWith('publish_document', { p_id: 7, p_rev_no: 2, p_publish_note: null });
  expect(toast).toHaveBeenCalledWith('v4로 확정했습니다.');
});

it('확정 전에 미해결 질문과 수정 요청을 경고하되 확정은 막지 않는다 (v0.4.0)', async () => {
  select.mockResolvedValueOnce({ id: 30 });
  fetchOpenQuestions.mockResolvedValueOnce([{ id: 1, target_id: 30, body: '?', created_at: '' }]);
  fetchRevisionReviews.mockResolvedValueOnce([{ id: 1, revision_id: 30, state: 'changes_requested', reviewer_name: '개발자' }]);
  ask.mockResolvedValueOnce({ reason: '' });
  rpc.mockResolvedValueOnce(undefined);
  const { result } = renderHook(() => usePublishConfirm());
  await result.current({ docId: 7, revNo: 2, nextVersion: 1 });
  const msg = render(<>{ask.mock.calls[0][0].message}</>);
  expect(msg.container.textContent).toContain('미해결 질문 1개');
  expect(msg.container.textContent).toContain('개발자');
  expect(rpc).toHaveBeenCalledWith('publish_document', expect.objectContaining({ p_id: 7, p_rev_no: 2 }));
});
