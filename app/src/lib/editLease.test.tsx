// v0.4.0 #5 기획서 편집 잠금
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const calls: Array<[string, Record<string, unknown>]> = [];
let responses: Record<string, unknown> = {};
vi.mock('./api', () => ({
  rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
    calls.push([fn, args]);
    const r = responses[fn];
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? (r as () => unknown)() : r;
  }),
}));

import { LEASE_RENEW_MS, leaseFromAcquire, useDocEditLease } from './editLease';

beforeEach(() => { calls.length = 0; responses = {}; });
afterEach(() => { vi.useRealTimers(); });

describe('편집 잠금', () => {
  it('획득 결과를 상태로 바꾼다', () => {
    expect(leaseFromAcquire({ acquired: true, token: 't', generation: 2 }).status).toBe('held');
    expect(leaseFromAcquire({ acquired: false, holder_name: '민지' })).toMatchObject({ status: 'locked', holderName: '민지' });
  });

  it('얻으면 편집, 화면을 떠나면 해제', async () => {
    responses = { acquire_edit_lease: { acquired: true, token: 'tok-1', generation: 1, expires_at: '2026-12-09T10:00:00Z' } };
    const { result, unmount } = renderHook(() => useDocEditLease(7, true));
    await waitFor(() => expect(result.current.held).toBe(true));
    unmount();
    expect(calls.at(-1)).toEqual(['release_edit_lease', { p_document_id: 7, p_token: 'tok-1' }]);
  });

  it('다른 사람이 편집 중이면 읽기 전용, 인수하면 편집', async () => {
    responses = {
      acquire_edit_lease: { acquired: false, holder_name: '서연', expires_at: '2026-12-09T10:00:00Z' },
      take_over_edit_lease: { acquired: true, token: 'tok-2', generation: 3, expires_at: '2026-12-09T10:03:00Z' },
    };
    const { result } = renderHook(() => useDocEditLease(7, true));
    await waitFor(() => expect(result.current.lease.status).toBe('locked'));
    expect(result.current.lease.holderName).toBe('서연');
    await act(async () => { await result.current.takeOver('급한 수정'); });
    expect(result.current.held).toBe(true);
    expect(calls.find(([fn]) => fn === 'take_over_edit_lease')?.[1]).toMatchObject({ p_document_id: 7, p_reason: '급한 수정' });
  });

  it('60초마다 갱신하고, 빼앗기면 읽기 전용으로 바뀐다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    responses = {
      acquire_edit_lease: { acquired: true, token: 'tok-3', generation: 1 },
      renew_edit_lease: { status: 'lost', holder_name: '지훈' },
    };
    const { result } = renderHook(() => useDocEditLease(9, true));
    await waitFor(() => expect(result.current.held).toBe(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(LEASE_RENEW_MS); });
    expect(calls.some(([fn, a]) => fn === 'renew_edit_lease' && a.p_token === 'tok-3')).toBe(true);
    expect(result.current.lease).toMatchObject({ status: 'lost', holderName: '지훈' });
  });

  it('잠금을 확인할 수 없으면 오류 상태(편집 화면이 경고와 함께 열어 둔다)', async () => {
    responses = { acquire_edit_lease: new Error('서버에 연결할 수 없습니다.') };
    const { result } = renderHook(() => useDocEditLease(3, true));
    await waitFor(() => expect(result.current.lease.status).toBe('error'));
  });

  it('꺼져 있으면 아무것도 부르지 않는다', () => {
    renderHook(() => useDocEditLease(3, false));
    expect(calls).toEqual([]);
  });
});
