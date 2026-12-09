import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({
  profile: { id: 'u1', display_name: '김민재', role: 'editor', status: 'active' }, meta: null, isAdminRole: false, outdated: false,
  version: '0.3.4', signOut: vi.fn(), offline: false, sync: { unread_notifications: 0 }, canEdit: true,
}) }));
vi.mock('../lib/queries', () => ({ useRefresh: () => vi.fn() }));
vi.mock('../nav/laneA', () => ({ laneANav: [], NotificationSlot: () => null, useTreeBadgeRenderer: () => () => null }));
vi.mock('../nav/laneB', () => ({ boardTab: { to: '/issues', enabled: true }, laneBNav: [] }));
vi.mock('../nav/v3', () => ({ v3Nav: [] }));
vi.mock('../v3/UpdateNotice', () => ({ UpdateNotice: () => null }));
vi.mock('../v3/DesktopNotifier', () => ({ DesktopNotifier: () => null }));
vi.mock('../v3/disciplines', () => ({ useDisciplineSync: () => {} }));
vi.mock('../lib/notificationReads', () => ({ useRealtimeSync: () => {}, useUnreadBadge: () => {} }));
vi.mock('../lib/native', async (getActual) => ({ ...(await getActual<typeof import('../lib/native')>()), listenDeepLinks: async () => () => {}, isTauri: false }));
vi.mock('./ui', () => ({ useAsk: () => async () => true, useToast: () => () => {} }));

import { Layout } from './Layout';

afterEach(cleanup);
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
}

describe('프로필 한 곳 (v0.3.4)', () => {
  it('오른쪽 위 프로필 메뉴만 있고, 내 프로필·설정·로그아웃이 들어 있다', () => {
    const router = createMemoryRouter([{ path: '/', element: <Layout />, children: [{ index: true, element: <p>홈</p> }, { path: 'settings', element: <p>설정 화면</p> }] }]);
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    // 왼쪽 레일에는 프로필·로그아웃이 없다
    const rail = screen.getByRole('navigation', { name: '빠른 도구' });
    expect(rail.querySelector('a[href="/me"]')).toBeNull();
    expect(rail.textContent).not.toContain('로그아웃');
    expect(screen.queryByLabelText('로그아웃')).toBeNull();
    // 오른쪽 위 메뉴
    const menus = document.querySelectorAll('summary[aria-label="김민재 메뉴"]');
    expect(menus).toHaveLength(1);
    expect(screen.getByRole('link', { name: '내 프로필' }).getAttribute('href')).toBe('/me');
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: '설정' }));
    expect(screen.getByText('설정 화면')).toBeTruthy();
  });
});
