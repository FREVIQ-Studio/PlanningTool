// 화면 공유 보기: 전체화면, 팝업창, 조작 막대, 오른쪽 클릭 메뉴, 보기 중지, 끝났을 때 정리
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenShare } from '../chat/voice';
import { getStreamVolume, resetVoicePrefsCache, setUserVolume } from './prefs';

const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown) => Promise.resolve()));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { closeAllPopouts, openPopout, popouts, setMainFull, useWatchingFullscreen } from './screenPopout';
import { CLICK_MS } from './useClickOrDouble';
import { IDLE_MS } from './ScreenPlayer';
import { ScreenPopouts, ScreenShareView } from './ScreenShareView';

const share = (id: string, over: Partial<ScreenShare> = {}): ScreenShare => ({ id, identity: `user-${id}`, local: false, hasAudio: true, attach: vi.fn(), detach: vi.fn(), ...over });
const nameOf = (u: string) => ({ 'user-a': '김밥', 'user-b': '이브' })[u] ?? u;
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);

/** window.open을 흉내 낸 새 창(다른 문서) */
function fakeWindow() {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const real = frame.contentWindow!;
  const win = { closed: false, focus: vi.fn(), addEventListener: real.addEventListener.bind(real), document: real.document };
  return { win, close: () => { win.closed = true; } };
}

function App({ screens, voice, onError = () => {}, view = true }: { screens: ScreenShare[]; voice: { setWatching: (id: string, on: boolean) => void }; onError?: (t: string) => void; view?: boolean }) {
  const full = useWatchingFullscreen();
  return <div data-testid="app" data-full={full}>
    {view && <ScreenShareView screens={screens} nameOf={nameOf} voice={voice} onError={onError} />}
    <ScreenPopouts screens={screens} nameOf={nameOf} voice={voice} />
  </div>;
}

// jsdom에는 popover 열기가 없어 전체화면 칸을 숨은 것으로 본다. 그래서 역할 대신 이름표로 찾는다
const tile = (name = '김밥의 화면') => document.querySelector<HTMLElement>(`figure[aria-label="${name}"]`)!;
const dbl = (el: Element) => { fireEvent.click(el, { detail: 1 }); fireEvent.click(el, { detail: 2 }); fireEvent.doubleClick(el); };

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); resetVoicePrefsCache(); });
afterEach(() => {
  cleanup();
  closeAllPopouts();
  setMainFull(null);
  invoke.mockClear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('screen share in the call view', () => {
  it('shows the stream as silent and locked when I muted that person for me', () => {
    setUserVolume('user-a', { muted: true });
    render(<App screens={[share('a')]} voice={{ setWatching: vi.fn() }} />);
    expect(within(tile()).getByRole<HTMLInputElement>('slider', { name: '공유 소리 음량' })).toMatchObject({ disabled: true, value: '0' });
    expect(within(tile()).getByRole<HTMLButtonElement>('button', { name: '나에게만 음소거한 사람' }).disabled).toBe(true);
    act(() => setUserVolume('user-a', { muted: false }));
    expect(within(tile()).getByRole('slider', { name: '공유 소리 음량' })).toMatchObject({ disabled: false, value: '100' });
  });

  it('goes full screen on double click without resizing the tile first, and back on double click or Esc', () => {
    render(<App screens={[share('a'), share('b')]} voice={{ setWatching: vi.fn() }} />);
    dbl(tile());
    act(() => { vi.advanceTimersByTime(CLICK_MS + 10); });
    expect(tile().className).toContain('full');
    expect(tile().className).not.toContain('big');
    expect(screen.getByTestId('app').dataset.full).toBe('true');
    dbl(tile());
    expect(tile().className).not.toContain('full');
    fireEvent.click(within(tile()).getByRole('button', { name: '전체화면' }));
    expect(tile().className).toContain('full');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(tile().className).not.toContain('full');
    expect(calls('screen_main_fullscreen')).toEqual([{ on: true }, { on: false }, { on: true }, { on: false }]);
  });

  it('keeps the same video element through full screen so the picture does not blink', () => {
    const a = share('a');
    render(<App screens={[a]} voice={{ setWatching: vi.fn() }} />);
    const video = tile().querySelector('video');
    dbl(tile());
    expect(tile().querySelector('video')).toBe(video);
    expect(a.attach).toHaveBeenCalledTimes(1);
  });

  it('leaves full screen when that share ends or the view goes away', () => {
    const voice = { setWatching: vi.fn() };
    const r = render(<App screens={[share('a'), share('b')]} voice={voice} />);
    dbl(tile());
    r.rerender(<App screens={[share('b')]} voice={voice} />);
    expect(calls('screen_main_fullscreen').at(-1)).toEqual({ on: false });
    dbl(tile('이브의 화면'));
    expect(calls('screen_main_fullscreen').at(-1)).toEqual({ on: true });
    r.rerender(<App screens={[share('b')]} voice={voice} view={false} />);
    expect(calls('screen_main_fullscreen').at(-1)).toEqual({ on: false });
  });

  it('enlarges one of several shares on a single click and keeps the others small', () => {
    const { container } = render(<App screens={[share('a'), share('b')]} voice={{ setWatching: vi.fn() }} />);
    fireEvent.click(tile('이브의 화면'), { detail: 1 });
    act(() => { vi.advanceTimersByTime(CLICK_MS); });
    expect(tile('이브의 화면').className).toContain('big');
    expect(within(container.querySelector<HTMLElement>('.voice-screens-strip')!).getAllByRole('figure')).toHaveLength(1);
  });

  it('shows the controls on mouse move and hides them when the mouse rests', () => {
    render(<App screens={[share('a')]} voice={{ setWatching: vi.fn() }} />);
    expect(tile().className).not.toContain('active');
    fireEvent.mouseMove(tile());
    expect(tile().className).toContain('active');
    act(() => { vi.advanceTimersByTime(IDLE_MS); });
    expect(tile().className).not.toContain('active');
    for (const b of within(tile()).getAllByRole('button', { hidden: true })) {
      expect(b.getAttribute('aria-label')).toBeTruthy();
      expect(b.title).toBeTruthy();
    }
  });

  it('changes the stream volume from the bar, only for that person', () => {
    render(<App screens={[share('a'), share('b')]} voice={{ setWatching: vi.fn() }} />);
    fireEvent.change(within(tile()).getByRole('slider', { name: '공유 소리 음량' }), { target: { value: '40' } });
    expect(getStreamVolume('user-a')).toEqual({ volume: 40, muted: false });
    fireEvent.click(within(tile()).getByRole('button', { name: '공유 소리 끄기' }));
    expect(getStreamVolume('user-a')).toEqual({ volume: 40, muted: true });
    fireEvent.click(within(tile()).getByRole('button', { name: '공유 소리 켜기' }));
    expect(getStreamVolume('user-a')).toEqual({ volume: 40, muted: false });
    expect(getStreamVolume('user-b')).toEqual({ volume: 100, muted: false });
  });

  it('has no sound or stop controls on my own screen', () => {
    render(<App screens={[share('a', { local: true })]} voice={{ setWatching: vi.fn() }} />);
    expect(within(tile('김밥 (내 화면)의 화면')).queryByRole('slider')).toBeNull();
    expect(within(tile('김밥 (내 화면)의 화면')).queryByRole('button', { name: '보기 중지' })).toBeNull();
  });

  it('offers the same actions in the right-click menu; Esc closes only the menu', () => {
    const setWatching = vi.fn();
    render(<App screens={[share('a')]} voice={{ setWatching }} />);
    dbl(tile());
    fireEvent.contextMenu(tile(), { clientX: 50, clientY: 50 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(tile().className).toContain('full');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.contextMenu(tile(), { clientX: 50, clientY: 50 });
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['공유 소리 끄기', '보기 중지', '크게 보기', '팝업창으로 빼기', '전체화면']);
    expect(within(menu).getByRole('slider', { name: '공유 소리 음량' })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '보기 중지' }));
    expect(setWatching).toHaveBeenCalledWith('a', false);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('lets me watch a stopped share again', () => {
    const setWatching = vi.fn();
    render(<App screens={[share('a', { stopped: true })]} voice={{ setWatching }} />);
    expect(tile().querySelector('video')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 보기' }));
    expect(setWatching).toHaveBeenCalledWith('a', true);
  });
});

describe('screen share popout window', () => {
  it('asks for its own window, plays there, toggles on-top and full screen, and docks back', () => {
    const w = fakeWindow();
    const open = vi.spyOn(window, 'open').mockReturnValue(w.win as unknown as Window);
    render(<App screens={[share('a')]} voice={{ setWatching: vi.fn() }} />);
    fireEvent.click(within(tile()).getByRole('button', { name: '팝업창으로 빼기' }));
    const url = String(open.mock.calls[0]![0]);
    // Rust(screenwin.rs)가 받는 주소 모양
    expect(url).toMatch(/^about:blank#folio-screen-[a-z0-9]{16}$/);
    const token = url.split('folio-screen-')[1];
    expect(calls('screen_window_show')).toEqual([{ token, from: 'main', full: false }]);
    expect(w.win.document.title).toBe('김밥의 화면');
    expect(tile().textContent).toContain('팝업창에서 보는 중');
    const pop = within(w.win.document.body);
    expect(w.win.document.querySelector('video')).toBeTruthy();
    fireEvent.click(pop.getByRole('button', { name: '항상 위에 두기' }));
    expect(calls('screen_window_on_top')).toEqual([{ token, on: true }]);
    expect(pop.getByRole('button', { name: '항상 위 끄기' })).toBeTruthy();
    fireEvent.doubleClick(pop.getByRole('figure'));
    expect(screen.getByTestId('app').dataset.full).toBe('true');
    fireEvent.click(pop.getByRole('button', { name: '전체화면 끝내기' }));
    expect(calls('screen_window_fullscreen')).toEqual([{ token, on: true }, { token, on: false }]);
    fireEvent.click(pop.getByRole('button', { name: '원래 자리로 되돌리기' }));
    expect(calls('screen_window_close')).toEqual([{ token }]);
    expect(tile().querySelector('video')).toBeTruthy();
  });

  it('closes when the share ends and comes back when the user closes the window', () => {
    const w = fakeWindow();
    vi.spyOn(window, 'open').mockReturnValue(w.win as unknown as Window);
    const voice = { setWatching: vi.fn() };
    const r = render(<App screens={[share('a')]} voice={voice} />);
    act(() => { openPopout('a', '김밥의 화면', 'main'); });
    w.close();
    act(() => { vi.advanceTimersByTime(400); });
    expect(popouts()).toHaveLength(0);
    expect(tile().querySelector('video')).toBeTruthy();
    expect(calls('screen_window_close')).toEqual([]);

    const w2 = fakeWindow();
    vi.spyOn(window, 'open').mockReturnValue(w2.win as unknown as Window);
    act(() => { openPopout('a', '김밥의 화면', 'main'); });
    r.rerender(<App screens={[]} voice={voice} />);
    expect(popouts()).toHaveLength(0);
    expect(calls('screen_window_close')).toHaveLength(1);
  });

  it('opened just for full screen (call window), it closes when full screen ends', () => {
    const w = fakeWindow();
    vi.spyOn(window, 'open').mockReturnValue(w.win as unknown as Window);
    render(<App screens={[share('a')]} voice={{ setWatching: vi.fn() }} />);
    act(() => { openPopout('a', '김밥의 화면', 'call', true); });
    expect(calls('screen_window_show')).toEqual([expect.objectContaining({ from: 'call', full: true })]);
    fireEvent.doubleClick(within(w.win.document.body).getByRole('figure'));
    expect(popouts()).toHaveLength(0);
    expect(calls('screen_window_close')).toHaveLength(1);
  });

  it('says so when the window cannot be opened', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const onError = vi.fn();
    render(<App screens={[share('a')]} voice={{ setWatching: vi.fn() }} onError={onError} />);
    fireEvent.click(within(tile()).getByRole('button', { name: '팝업창으로 빼기' }));
    expect(onError).toHaveBeenCalledWith('팝업창을 열지 못했습니다.');
    expect(tile().querySelector('video')).toBeTruthy();
  });
});
