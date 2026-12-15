// 알림을 막는 동안의 Folio 알림: 띄우지 않고 지나가며, 조용한 시간에 허용한 @멘션만 통과한다
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined);
const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const rows = [
  { id: 11, kind: 'assign', summary: '담당 지정', actor_name: '박', path: '/docs/1', seen: false },
  { id: 12, kind: 'mention', summary: '나를 부름', actor_name: '이', path: '/docs/2', seen: false },
];
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('../lib/native', async (orig) => ({ ...(await orig<typeof import('../lib/native')>()), isTauri: true }));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), rpc: async (name: string) => (name === 'get_notifications_v2' ? rows : name === 'get_my_work' ? [] : null) }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => auth.value }));
vi.mock('../chat/ChatProvider', () => ({ useChatController: () => null }));
vi.mock('../components/ui', () => ({ useToast: () => vi.fn(), useRun: () => vi.fn() }));

import { DesktopNotifier } from './DesktopNotifier';
import { readLastToastId, writeLastToastId } from './desktopNotify';
import { saveGatePrefs } from '../notify/gatePrefs';

const ME = '11111111-1111-4111-8111-111111111111';
const allDay = [{ days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:00' }];
const shown = () => invoke.mock.calls.filter((c) => c[0] === 'desktop_notify').map((c) => c[1]);
const show = async () => {
  auth.value = { profile: { id: ME, display_name: '김' }, offline: false, sync: { last_change_id: 12, unread_notifications: 2 } };
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><DesktopNotifier /></MemoryRouter></QueryClientProvider>);
  await waitFor(() => expect(readLastToastId(ME)).toBe(12));
  await act(async () => {});
};

beforeEach(() => { localStorage.clear(); invoke.mockClear(); writeLastToastId(ME, 10); });
afterEach(() => cleanup());

it('평소에는 시작 요약 한 건', async () => {
  await show();
  expect(shown()).toEqual([expect.objectContaining({ title: '읽지 않은 알림 2건', mention: false })]);
});
it('조용한 시간: 허용하면 멘션만 띄운다', async () => {
  saveGatePrefs(ME, { quiet: { enabled: true, allowMentions: true, allowCalls: true, rules: allDay } });
  await show();
  expect(shown()).toEqual([{ title: '멘션 · 이', body: '나를 부름', path: '/docs/2', mention: true }]);
});
it('조용한 시간: 멘션도 막으면 아무것도 띄우지 않고 지나간다', async () => {
  saveGatePrefs(ME, { quiet: { enabled: true, allowMentions: false, allowCalls: true, rules: allDay } });
  await show();
  expect(shown()).toEqual([]);
});
