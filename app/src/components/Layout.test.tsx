import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({
  profile: { id: 'u1', display_name: '김민재', role: 'editor', status: 'active' }, meta: null, isAdminRole: false, outdated: false,
  version: '0.3.4', signOut: vi.fn(), offline: false, sync: { unread_notifications: 0 }, canEdit: true,
}) }));
vi.mock('../lib/queries', () => ({ useRefresh: () => vi.fn() }));
vi.mock('../nav/laneA', () => ({ laneANav: [{ to: '/notifications', label: '알림함', Icon: () => null }], NotificationSlot: () => null, useTreeBadgeRenderer: () => () => null }));
vi.mock('../nav/laneB', () => ({ boardTab: { to: '/issues', enabled: true }, laneBNav: [{ to: '/issues?assignee=me', label: '내 이슈', Icon: () => null }] }));
vi.mock('../nav/v3', () => ({ v3Nav: [{ to: '/my-tasks', label: '내 할 일', Icon: () => null }, { to: '/calendar', label: '캘린더', Icon: () => null }] }));
vi.mock('./Sidebar', () => ({ Sidebar: () => <aside data-testid="tree-panel" /> }));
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
    // 빠른 도구 줄에는 프로필·로그아웃이 없다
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

describe('왼쪽 빠른 도구 줄 없애기 (0.6.2)', () => {
  const renderAt = (path: string) => {
    const page = (text: string) => <p>{text}</p>;
    const router = createMemoryRouter([{ path: '/', element: <Layout />, children: [
      { index: true, element: page('홈 화면') }, { path: 'docs', element: page('기획서 화면') }, { path: 'builds', element: page('빌드 화면') },
      { path: 'unassigned', element: page('미배정 화면') }, { path: 'my-tasks', element: page('내 할 일 화면') }, { path: 'issues', element: page('이슈 화면') },
      { path: 'calendar', element: page('캘린더 화면') }, { path: 'history', element: page('이력 화면') },
    ] }], { initialEntries: [path] });
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    return router;
  };

  it('왼쪽 줄이 없고, 위쪽 빠른 도구에는 탭과 겹치지 않는 새 기획서만 남는다(0.7.1)', () => {
    renderAt('/');
    expect(document.querySelector('.shell-rail')).toBeNull();
    const quick = screen.getByRole('navigation', { name: '빠른 도구' });
    expect(quick.closest('header.shell-topbar')).not.toBeNull();
    expect(quick.querySelector('a[href="/docs?create=1"]')?.getAttribute('aria-label')).toBe('새 기획서');
    for (const href of ['/unassigned', '/my-tasks', '/issues?assignee=me', '/notifications']) expect(quick.querySelector(`a[href="${href}"]`)).toBeNull();
    expect(screen.getByRole('button', { name: /검색/ }).closest('header')).not.toBeNull();
  });

  it('미배정·내 할 일·내 이슈는 각 탭 안의 보기 줄로 가고, 그 보기에서도 탭이 켜져 있다', () => {
    const router = renderAt('/');
    const tab = (name: string) => screen.getByRole('navigation', { name: '주요 화면' }).querySelector(`a[title="${name}"]`)!;
    fireEvent.click(screen.getByRole('navigation', { name: '홈 보기' }).querySelector('a[href="/my-tasks"]')!);
    expect(screen.getByText('내 할 일 화면')).toBeTruthy();
    expect(tab('홈').classList.contains('active')).toBe(true);
    fireEvent.click(tab('빌드'));
    fireEvent.click(screen.getByRole('link', { name: '미배정' }));
    expect(screen.getByText('미배정 화면')).toBeTruthy();
    expect(tab('빌드').classList.contains('active')).toBe(true);
    expect(tab('홈').classList.contains('active')).toBe(false);
    fireEvent.click(tab('보드'));
    fireEvent.click(screen.getByRole('link', { name: '내 이슈' }));
    expect(router.state.location.pathname + router.state.location.search).toBe('/issues?assignee=me');
    expect(screen.getByRole('link', { name: '내 이슈' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: '전체 이슈' }).getAttribute('aria-current')).toBeNull();
    // 보기 줄이 없는 화면
    fireEvent.click(tab('캘린더'));
    expect(document.querySelector('.shell-subviews')).toBeNull();
  });

  it('계층 패널 접기·열기는 위쪽 막대에서 한다', () => {
    localStorage.removeItem('ui-panel');
    renderAt('/docs');
    expect(screen.getByTestId('tree-panel')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: '계층 패널 접기' });
    expect(toggle.closest('header')).not.toBeNull();
    fireEvent.click(toggle);
    expect(screen.queryByTestId('tree-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '계층 패널 열기' }));
    expect(screen.getByTestId('tree-panel')).toBeTruthy();
  });

  it('Ctrl+숫자 단축키로 위쪽 탭을 연다', () => {
    const router = renderAt('/');
    fireEvent.keyDown(window, { key: '2', ctrlKey: true });
    expect(router.state.location.pathname).toBe('/builds');
    fireEvent.keyDown(window, { key: '3', ctrlKey: true });
    expect(router.state.location.pathname).toBe('/docs');
    fireEvent.keyDown(window, { key: '6', ctrlKey: true });
    expect(router.state.location.pathname).toBe('/history');
    fireEvent.keyDown(window, { key: '1', ctrlKey: true });
    expect(router.state.location.pathname).toBe('/');
  });
});
