import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NotificationFeed } from './Notifications';

const rpcMock = vi.hoisted(() => vi.fn());
vi.mock('../../auth/AuthProvider', () => ({
  useAuth: () => ({ profile: { id: 'u1', display_name: '테스터' }, offline: false, canParticipate: true }),
}));
vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), rpc: rpcMock }));

beforeEach(() => { localStorage.clear(); rpcMock.mockReset(); });
afterEach(cleanup);

it('알림함에서 지우기 버튼을 누르면 즉시 사라지고 읽음 처리되며 다시 열어도 유지된다', async () => {
  const sample = [
    { id: 10, at: '2026-12-14T01:00:00Z', action: 'set_doc_plan', entity_type: 'document', entity_id: 5, summary: '기획서 마감일 변경: 전투', actor_name: '민성', by_ai: false, seen: false, path: '/docs/5' },
    { id: 9, at: '2026-12-14T00:00:00Z', action: 'comment', entity_type: 'comment', entity_id: 1, summary: '새 댓글', actor_name: '민성', by_ai: false, seen: true, path: '/docs/5' },
  ];
  rpcMock.mockImplementation(async (fn: string) => (fn === 'get_notifications' ? sample : null));

  const mount = () => render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><NotificationFeed /></MemoryRouter>
    </QueryClientProvider>,
  );

  mount();
  expect(await screen.findByText('기획서 마감일 변경: 전투')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '기획서 마감일 변경: 전투 알림 지우기' }));
  expect(screen.queryByText('기획서 마감일 변경: 전투')).toBeNull();
  await waitFor(() => expect(rpcMock).toHaveBeenCalledWith('mark_notification_read', { p_id: 10 }));

  cleanup();
  mount();
  expect(await screen.findByText('새 댓글')).toBeTruthy();
  expect(screen.queryByText('기획서 마감일 변경: 전투')).toBeNull();
});

it('마감일로부터 3일 이상 지난 기획서 일정 알림은 알림함에서 제외한다', async () => {
  const now = new Date();
  const past = (days: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const sample = [
    { id: 20, at: '2026-12-10T01:00:00Z', action: 'set_doc_plan', entity_type: 'document', entity_id: 50, summary: '오래된 마감 알림', actor_name: '민성', by_ai: false, seen: false, path: '/docs/50' },
    { id: 21, at: '2026-12-14T01:00:00Z', action: 'set_doc_plan', entity_type: 'document', entity_id: 51, summary: '최근 마감 알림', actor_name: '민성', by_ai: false, seen: false, path: '/docs/51' },
  ];
  rpcMock.mockImplementation(async (fn: string) => (fn === 'get_notifications' ? sample : null));
  const qc = new QueryClient();
  qc.setQueryData(['documents'], [
    { id: 50, due_date: past(3) },
    { id: 51, due_date: past(2) },
  ]);
  render(<QueryClientProvider client={qc}><MemoryRouter><NotificationFeed /></MemoryRouter></QueryClientProvider>);
  expect(await screen.findByText('최근 마감 알림')).toBeTruthy();
  expect(screen.queryByText('오래된 마감 알림')).toBeNull();
});
