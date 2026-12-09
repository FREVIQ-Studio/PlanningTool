import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { rpc, channel, removeChannel } = vi.hoisted(() => {
  const handlers: { cb?: () => void; status?: (s: string) => void } = {};
  const ch = {
    handlers,
    on: vi.fn((_t: string, _f: unknown, cb: () => void) => { handlers.cb = cb; return ch; }),
    subscribe: vi.fn((cb: (s: string) => void) => { handlers.status = cb; return ch; }),
  };
  return { rpc: vi.fn(), channel: ch, removeChannel: vi.fn() };
});
vi.mock('./api', async (getActual) => ({ ...(await getActual<typeof import('./api')>()), rpc }));
vi.mock('./supabase', () => ({ supabase: { channel: vi.fn(() => channel), removeChannel } }));

import { applyNotificationRead, markNotificationRead, REALTIME_DEBOUNCE_MS, useRealtimeSync } from './notificationReads';
import { recentMarkFor } from './seenMarks';
import { describeNotificationStatus } from '../v3/desktopNotify';

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

const row = (id: number, seen: boolean) => ({ id, seen, at: '', action: 'comment', entity_type: 'comment', entity_id: id, summary: `알림 ${id}`, actor_name: null, by_ai: false, path: '/x' });
function seed() {
  const qc = new QueryClient();
  qc.setQueryData<InfiniteData<ReturnType<typeof row>[]>>(['notifications', 'u1', 8], { pages: [[row(3, false), row(2, false), row(1, true)]], pageParams: [null] });
  qc.setQueryData(['sync-state', 'u1'], { last_change_id: 3, changed_types: [], unread_notifications: 2, app_meta_rev: 0, usage_level: 'ok' });
  return qc;
}
const unread = (qc: QueryClient) => (qc.getQueryData(['sync-state', 'u1']) as { unread_notifications: number }).unread_notifications;
const seenOf = (qc: QueryClient, id: number) => (qc.getQueryData(['notifications', 'u1', 8]) as InfiniteData<ReturnType<typeof row>[]>).pages[0].find((r) => r.id === id)!.seen;

describe('알림 하나 읽음 처리 (v0.3.4)', () => {
  it('누른 알림만 바로 읽음으로 바꾸고 안 읽은 개수를 줄인다', () => {
    const qc = seed();
    expect(applyNotificationRead(qc, 'u1', 2)).toBe(true);
    expect(seenOf(qc, 2)).toBe(true);
    expect(seenOf(qc, 3)).toBe(false);
    expect(unread(qc)).toBe(1);
    // 이미 읽은 알림은 개수를 다시 줄이지 않는다
    expect(applyNotificationRead(qc, 'u1', 2)).toBe(false);
    expect(applyNotificationRead(qc, 'u1', 1)).toBe(false);
    expect(unread(qc)).toBe(1);
  });

  it('서버에 읽음을 기록하고 끝나면 서버 값으로 다시 읽는다(실패해도)', async () => {
    const qc = seed();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    rpc.mockResolvedValueOnce(null);
    await markNotificationRead(qc, 'u1', 3);
    expect(rpc).toHaveBeenCalledWith('mark_notification_read', { p_id: 3 });
    expect(unread(qc)).toBe(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: ['sync-state', 'u1'] });
    rpc.mockRejectedValueOnce(new Error('네트워크'));
    await expect(markNotificationRead(qc, 'u1', 2)).rejects.toThrow('네트워크');
    expect(spy).toHaveBeenCalledTimes(4);
  });
});

describe('새 알림 즉시 반영 (Realtime)', () => {
  it('change_log INSERT를 받으면 짧게 모아 동기화 상태를 다시 읽는다', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const refetch = vi.spyOn(qc, 'refetchQueries').mockResolvedValue();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { unmount } = renderHook(() => useRealtimeSync('u1', true), { wrapper });
    expect(channel.on).toHaveBeenCalledWith('postgres_changes', { event: 'INSERT', schema: 'public', table: 'change_log' }, expect.any(Function));
    channel.handlers.cb!();
    channel.handlers.cb!();
    channel.handlers.cb!();
    await act(async () => { vi.advanceTimersByTime(REALTIME_DEBOUNCE_MS + 10); });
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledWith({ queryKey: ['sync-state', 'u1'] });
    unmount();
    expect(removeChannel).toHaveBeenCalledOnce();
  });

  it('로그인 전·오프라인에는 구독하지 않는다', () => {
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    renderHook(() => useRealtimeSync(null, true), { wrapper });
    renderHook(() => useRealtimeSync('u1', false), { wrapper });
    expect(channel.subscribe).not.toHaveBeenCalled();
  });
});

describe('목록 N/U 표시 (v0.3.4)', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  it('최근에 생기거나 바뀌었어도 그 뒤에 열어 봤으면 지운다', () => {
    expect(recentMarkFor('2026-12-09T10:00:00Z', '2026-12-09T10:00:00Z', undefined, now)).toBe('N');
    expect(recentMarkFor('2026-12-09T10:00:00Z', '2026-12-09T10:00:00Z', '2026-12-09T11:00:00Z', now)).toBeNull();
    expect(recentMarkFor('2026-12-09T10:00:00Z', '2026-12-09T11:30:00Z', '2026-12-09T11:00:00Z', now)).toBe('U');
    expect(recentMarkFor('2026-12-01T10:00:00Z', '2026-12-09T11:30:00Z', null, now)).toBe('U');
    expect(recentMarkFor('2026-12-01T10:00:00Z', '2026-12-02T10:00:00Z', null, now)).toBeNull();
  });
});

describe('Windows 알림 진단', () => {
  it('꺼짐·등록 안 됨·방해 금지를 설명한다', () => {
    const off = describeNotificationStatus({ setting: 'disabled_app', mode: 'unrestricted', app_id: 'x', supported: true });
    expect(off.blocked).toBe(true);
    expect(off.fix).toContain('시스템 → 알림');
    const reg = describeNotificationStatus({ setting: 'not_registered', mode: 'unknown', app_id: 'x', supported: true });
    expect(reg.blocked).toBe(true);
    expect(reg.fix).toContain('다시 설치');
    const dnd = describeNotificationStatus({ setting: 'enabled', mode: 'priority_only', app_id: 'x', supported: true });
    expect(dnd.blocked).toBe(false);
    expect(dnd.lines.some((l) => !l.ok && l.text.includes('방해 금지'))).toBe(true);
    const ok = describeNotificationStatus({ setting: 'enabled', mode: 'unrestricted', app_id: 'x', supported: true });
    expect(ok.lines.every((l) => l.ok)).toBe(true);
  });
});
