// 화면 공유 팝업창(별도 OS 창)과 본 창 전체화면 관리. React 밖에 둔다.
// - 창은 window.open으로 연다. 본 창과 스크립트를 함께 써서 진짜 영상 트랙을 그대로 붙일 수 있다.
//   Rust(src-tauri/src/screenwin.rs)가 그 요청을 Tauri 창으로 만들고, 보이기·전체화면·항상 위·닫기를 맡는다.
// - 창 안 내용은 ScreenPopouts(React 포털)가 그린다. 앱에 늘 떠 있는 CallHost에 두어 다른 화면으로 가도 창이 남는다.
import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';

export interface Popout {
  /** 화면 공유 id */
  id: string;
  win: Window;
  token: string;
  full: boolean;
  onTop: boolean;
  /** 전체화면만 하려고 연 창(통화 창 미리보기 두 번 누르기). 전체화면을 끝내면 창도 닫는다 */
  fullOnly: boolean;
}

const CLOSED_EVERY_MS = 300;
let list: Popout[] = [];
/** 본 창에서 전체화면으로 보는 화면 공유 id */
let mainFull: string | null = null;
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setInterval>>();
const notify = () => { for (const f of listeners) f(); };
const emit = (next: Popout[]) => { list = next; notify(); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const get = () => list;
const patch = (id: string, p: Partial<Popout>) => emit(list.map((x) => (x.id === id ? { ...x, ...p } : x)));
const call = (cmd: string, args: Record<string, unknown>) => { void invoke(cmd, args).catch(() => {}); };

export const popouts = get;
export const usePopouts = () => useSyncExternalStore(subscribe, get, get);

const getMainFull = () => mainFull;
export const useMainFull = () => useSyncExternalStore(subscribe, getMainFull, getMainFull);

/** 본 창 전체화면으로 본다(null이면 끝낸다). 화면은 그 영상이 창을 채우고(CSS), 창은 Rust가 모니터 전체로 키운다 */
export function setMainFull(id: string | null): void {
  if (mainFull === id) return;
  const was = mainFull;
  mainFull = id;
  notify();
  if ((was === null) !== (id === null)) call('screen_main_fullscreen', { on: id !== null });
}

const anyFull = () => mainFull !== null || list.some((p) => p.full);
/** 어느 창에서든 화면 공유를 전체화면으로 보는 중인가(통화 창이 영상을 가리지 않게 숨긴다) */
export const useWatchingFullscreen = () => useSyncExternalStore(subscribe, anyFull, anyFull);

function newToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => (b % 36).toString(36)).join('');
}

/** 본 창의 스타일과 테마를 새 창에 옮긴다. 테마를 바꾸면 따라간다 */
function dress(win: Window): void {
  const doc = win.document;
  const root = doc.documentElement;
  const theme = () => {
    root.style.cssText = document.documentElement.style.cssText;
    for (const a of ['class', 'data-theme', 'lang']) {
      const v = document.documentElement.getAttribute(a);
      if (v === null) root.removeAttribute(a);
      else root.setAttribute(a, v);
    }
  };
  theme();
  const watch = new MutationObserver(theme);
  watch.observe(document.documentElement, { attributes: true });
  win.addEventListener('pagehide', () => watch.disconnect());
  for (const el of document.querySelectorAll('link[rel="stylesheet"], style')) {
    const copy = doc.importNode(el, true);
    // 새 창의 주소는 about:blank라 상대 주소가 통하지 않는다
    if (el instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = el.href;
    doc.head.appendChild(copy);
  }
  doc.body.className = 'voice-popout-body';
}

/** 화면 하나를 팝업창으로 뺀다. 이미 떠 있으면 앞으로(전체화면 요청이면 전체화면으로). 창을 열지 못하면 false */
export function openPopout(id: string, title: string, from: 'main' | 'call', full = false): boolean {
  const cur = list.find((x) => x.id === id);
  if (cur && !cur.win.closed) {
    if (full) setPopoutFull(id, true);
    else cur.win.focus();
    return true;
  }
  const token = newToken();
  const win = window.open(`about:blank#folio-screen-${token}`, '', 'width=1120,height=630');
  if (!win) return false;
  win.document.title = title;
  dress(win);
  emit([...list.filter((x) => x.id !== id), { id, win, token, full, onTop: false, fullOnly: full }]);
  clearInterval(timers.get(id));
  timers.set(id, setInterval(() => { if (win.closed) forget(id); }, CLOSED_EVERY_MS));
  call('screen_window_show', { token, from, full });
  return true;
}

function forget(id: string): void {
  clearInterval(timers.get(id));
  timers.delete(id);
  if (list.some((x) => x.id === id)) emit(list.filter((x) => x.id !== id));
}

/** 원래 자리로 되돌린다(공유·통화가 끝났을 때도) */
export function closePopout(id: string): void {
  const p = list.find((x) => x.id === id);
  if (!p) return;
  forget(id);
  call('screen_window_close', { token: p.token });
}

export function closeAllPopouts(): void {
  for (const p of list) closePopout(p.id);
}

export function setPopoutFull(id: string, full: boolean): void {
  const p = list.find((x) => x.id === id);
  if (!p || p.full === full) return;
  if (!full && p.fullOnly) { closePopout(id); return; }
  patch(id, { full });
  call('screen_window_fullscreen', { token: p.token, on: full });
}

export function setPopoutOnTop(id: string, onTop: boolean): void {
  const p = list.find((x) => x.id === id);
  if (!p) return;
  patch(id, { onTop });
  call('screen_window_on_top', { token: p.token, on: onTop });
}
