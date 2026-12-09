import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// 검색 팔레트(v0.4.0)는 빌드·항목·기획서 캐시와 로그인 정보를 읽는다
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: null, offline: false }) }));
vi.mock('../lib/queries', () => ({ useBuilds: () => ({ data: [] }), useAllItems: () => ({ data: [] }), useDocuments: () => ({ data: [] }) }));
import { createHashRouter, Link, Outlet, RouterProvider, useBlocker, useLocation } from 'react-router';
import { useState } from 'react';
import { NavButtons, NavGestureListener, useNavHistory } from './NavGestures';
import { HelpDialog, SHORTCUT_GROUPS } from './HelpDialog';

function Shell() {
  const h = useNavHistory();
  const loc = useLocation();
  return <>
    <NavButtons {...h} />
    <NavGestureListener go={h.go} />
    <p data-testid="where">{loc.pathname}</p>
    <Link to="/a">A</Link> <Link to="/b">B</Link>
    <Outlet />
  </>;
}
function Editor() {
  const [dirty, setDirty] = useState(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  return <div>
    <textarea aria-label="본문" onChange={() => setDirty(true)} />
    {blocker.state === 'blocked' && <div role="alertdialog">저장하지 않은 변경
      <button onClick={() => blocker.reset()}>계속 편집</button><button onClick={() => blocker.proceed()}>나가기</button></div>}
  </div>;
}

const where = () => screen.getByTestId('where').textContent;
const back = () => screen.getByRole('button', { name: '뒤로 (Alt+←)' }) as HTMLButtonElement;
const forward = () => screen.getByRole('button', { name: '앞으로 (Alt+→)' }) as HTMLButtonElement;
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));

function mount() {
  const router = createHashRouter([{ path: '/', element: <Shell />, children: [{ path: 'a', element: <p>A 화면</p> }, { path: 'b', element: <Editor /> }] }]);
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => { window.history.replaceState(null, '', '#/'); });
afterEach(() => cleanup());

describe('뒤로/앞으로', () => {
  it('처음에는 두 버튼 모두 비활성, 이동 뒤 뒤로만 활성', async () => {
    mount();
    expect(back().disabled).toBe(true);
    expect(forward().disabled).toBe(true);
    fireEvent.click(screen.getByText('A'));
    await settle();
    expect(where()).toBe('/a');
    expect(back().disabled).toBe(false);
    expect(forward().disabled).toBe(true);
  });

  it('마우스 뒤로·앞으로 버튼', async () => {
    mount();
    fireEvent.click(screen.getByText('A'));
    await settle();
    fireEvent.mouseUp(window, { button: 3 });
    await settle();
    expect(where()).toBe('/');
    expect(forward().disabled).toBe(false);
    fireEvent.mouseUp(window, { button: 4 });
    await settle();
    expect(where()).toBe('/a');
  });

  it('Alt+←/→, 편집 칸에 포커스가 있으면 이동하지 않는다', async () => {
    mount();
    fireEvent.click(screen.getByText('A'));
    await settle();
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    await settle();
    expect(where()).toBe('/');
    fireEvent.click(screen.getByText('B'));
    await settle();
    const box = screen.getByLabelText('본문');
    box.focus();
    const ev = fireEvent.keyDown(box, { key: 'ArrowLeft', altKey: true });
    await settle();
    expect(ev).toBe(false); // WebView 기본 뒤로 가기도 막는다
    expect(where()).toBe('/b');
  });

  it('터치패드 스와이프(오른쪽으로 밀기)로 뒤로', async () => {
    mount();
    fireEvent.click(screen.getByText('A'));
    await settle();
    for (let i = 0; i < 10; i++) fireEvent.wheel(document.body, { deltaX: -30, deltaY: 0, deltaMode: 0 });
    await settle();
    expect(where()).toBe('/');
  });

  it('저장하지 않은 편집이 있으면 뒤로 가기 전에 경고한다', async () => {
    mount();
    fireEvent.click(screen.getByText('B'));
    await settle();
    fireEvent.change(screen.getByLabelText('본문'), { target: { value: '수정' } });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.mouseUp(window, { button: 3 });
    await settle();
    expect(screen.getByRole('alertdialog').textContent).toContain('저장하지 않은 변경');
    expect(where()).toBe('/b');
    fireEvent.click(screen.getByText('계속 편집'));
    await settle();
    expect(where()).toBe('/b');
    fireEvent.click(back());
    await settle();
    fireEvent.click(screen.getByText('나가기'));
    await settle();
    expect(where()).toBe('/');
  });
});

describe('도움말', () => {
  it('넣은 단축키와 제스처를 모두 보여 준다', () => {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      HTMLDialogElement.prototype.close = function () { this.open = false; };
    }
    render(<HelpDialog onClose={() => {}} />);
    for (const label of ['Alt + ← / Alt + →', '마우스 뒤로 / 앞으로 버튼', '터치패드 두 손가락 오른쪽 / 왼쪽 스와이프', 'Esc', 'Ctrl + K']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(SHORTCUT_GROUPS.flatMap((g) => g.rows).length).toBeGreaterThanOrEqual(9);
  });
});

describe('Esc 일관화', () => {
  it('메뉴는 포커스가 밖에 있어도 Esc로 닫힌다', async () => {
    const { Menu } = await import('./ui/index');
    render(<><Menu label="더보기"><button>항목</button></Menu><button>바깥</button></>);
    const details = document.querySelector('details')!;
    details.setAttribute('open', '');
    screen.getByText('바깥').focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(details.open).toBe(false);
  });
  it('검색 팔레트는 Esc로 닫힌다', async () => {
    const { CommandPalette } = await import('./CommandPalette');
    let closed = 0;
    const router = createHashRouter([{ path: '*', element: <CommandPalette onClose={() => { closed++; }} /> }]);
    render(<RouterProvider router={router} />);
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closed).toBe(1);
  });
});
