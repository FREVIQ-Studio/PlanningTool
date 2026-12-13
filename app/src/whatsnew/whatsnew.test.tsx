import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseNote } from './notes';
import { initWhatsNew, markSeen, notesBetween, RELEASE_NOTES, SEEN_KEY, unseenNotes } from './seen';
import { CALM_MS, WhatsNewWindow } from './WhatsNewHost';
import { UpdateNotice, type UpdaterApi } from '../v3/UpdateNotice';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ version: '0.7.2' }) }));

const n = (version: string): ReleaseNote => ({ version, date: '2026-12-20', title: `제목 ${version}`, new: [{ title: `기능 ${version}`, text: '설명' }], improved: [], fixed: [] });
const NOTES = [n('0.10.0'), n('0.9.1'), n('0.9.0'), n('0.8.0')];
const notInCall = () => false;

let hidden = false;
beforeEach(() => {
  // jsdom에는 showModal이 없다
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  localStorage.clear();
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.useFakeTimers();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const wait = (ms = CALM_MS + 1000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const dialog = () => screen.queryByRole('dialog', { name: '새로운 기능' });
const start = (version: string, inCall = notInCall) => render(<WhatsNewWindow version={version} inCall={inCall} notes={NOTES} />);
const titles = () => within(dialog()!).getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

describe('새로운 기능 창', () => {
  it('처음 설치한 PC에는 띄우지 않고, 다음 업데이트부터 띄운다', async () => {
    localStorage.setItem('folio-theme', '{}'); // 알림 창·통화 창이 먼저 쓸 수 있는 키는 흔적으로 보지 않는다
    initWhatsNew();
    start('0.9.0');
    await wait();
    expect(dialog()).toBeNull();
    expect(localStorage.getItem(SEEN_KEY)).toBe('0.9.0');
    cleanup();
    initWhatsNew();
    start('0.9.1');
    await wait();
    expect(titles()).toEqual(['제목 0.9.1']);
  });

  it('0.8.0을 쓰던 PC가 이 창이 있는 첫 버전으로 올라오면 그 버전을 띄운다', async () => {
    localStorage.setItem('folio.chat.enabled.u1', '1');
    initWhatsNew();
    start('0.9.0');
    await wait();
    expect(titles()).toEqual(['제목 0.9.0']);
  });

  it('닫으면 다시 켜도 뜨지 않는다. 안 닫고 끄면 다시 뜬다', async () => {
    localStorage.setItem(SEEN_KEY, '0.8.0');
    start('0.9.0');
    await wait();
    expect(dialog()).toBeTruthy();
    cleanup();
    start('0.9.0');
    await wait();
    // Esc는 dialog의 cancel 이벤트로 온다
    fireEvent(dialog()!, new Event('cancel', { cancelable: true }));
    expect(dialog()).toBeNull();
    cleanup();
    start('0.9.0');
    await wait();
    expect(dialog()).toBeNull();
  });

  it('여러 버전을 건너뛰면 못 본 버전을 최신 순으로 한 창에 모은다', async () => {
    localStorage.setItem(SEEN_KEY, '0.8.0');
    start('0.10.0');
    await wait();
    expect(titles()).toEqual(['제목 0.10.0', '제목 0.9.1', '제목 0.9.0']);
    expect(within(dialog()!).getByRole('navigation', { name: '버전 바로 가기' })).toBeTruthy();
    fireEvent.click(within(dialog()!).getByRole('button', { name: '0.9.0' }));
    expect(document.activeElement?.textContent).toBe('제목 0.9.0');
  });

  it('통화 중이면 미루고, 보는 중에 통화가 시작되면 비켰다가 끝난 뒤 다시 띄운다', async () => {
    localStorage.setItem(SEEN_KEY, '0.8.0');
    let call = true;
    start('0.9.0', () => call);
    await wait(60_000);
    expect(dialog()).toBeNull();
    call = false;
    await wait();
    expect(dialog()).toBeTruthy();
    call = true;
    await wait();
    expect(dialog()).toBeNull();
    expect(localStorage.getItem(SEEN_KEY)).toBe('0.8.0');
    call = false;
    await wait();
    expect(dialog()).toBeTruthy();
  });

  it('트레이에 있으면 창을 연 뒤에 띄우고, 글을 쓰는 동안에는 기다린다', async () => {
    localStorage.setItem(SEEN_KEY, '0.8.0');
    hidden = true;
    start('0.9.0');
    await wait(60_000);
    expect(dialog()).toBeNull();
    hidden = false;
    for (let i = 0; i < 5; i++) { await wait(1000); fireEvent.keyDown(window, { key: 'a' }); }
    expect(dialog()).toBeNull();
    await wait();
    expect(dialog()).toBeTruthy();
  });

  it('새 내역이 없는 버전이면 조용히 기억만 하고, 예전 버전으로 되돌려도 기록을 지킨다', async () => {
    localStorage.setItem(SEEN_KEY, '0.10.0');
    start('0.10.1');
    await wait();
    expect(dialog()).toBeNull();
    expect(localStorage.getItem(SEEN_KEY)).toBe('0.10.1');
    markSeen('0.9.0');
    expect(localStorage.getItem(SEEN_KEY)).toBe('0.10.1');
    expect(unseenNotes('0.9.0', NOTES)).toEqual([]);
  });
});

describe('같은 내용을 다시 보는 곳', () => {
  it('설정의 앱 버전 칸에서 지금 버전까지의 지난 내역을 본다', async () => {
    const { UpdateSettings } = await import('../settings/AppSettings');
    render(<UpdateSettings desktop={false} />);
    fireEvent.click(screen.getByRole('button', { name: '지난 패치 내역' }));
    const d = screen.getByRole('dialog', { name: '지난 패치 내역' });
    expect(within(d).getAllByRole('heading', { level: 2 })).toHaveLength(notesBetween(RELEASE_NOTES, null, '0.7.2').length);
    expect(d.textContent).not.toContain('버전 0.8.0');
    expect(d.textContent).toContain('버전 0.6.0');
  });

  it('설치 전 알림에서 바뀌는 점을 보고, 내용이 없으면 단추를 숨긴다', async () => {
    const api = (releases?: ReleaseNote[]): UpdaterApi => ({ enabled: async () => true, relaunch: async () => {}, check: async () => ({ version: '0.9.0', releases, install: async () => {} }) });
    await act(async () => { render(<UpdateNotice api={api([n('0.9.0')])} notify={() => {}} />); });
    fireEvent.click(screen.getByRole('button', { name: '바뀌는 점 보기' }));
    expect(screen.getByRole('dialog', { name: '새 버전 0.9.0에서 바뀌는 점' }).textContent).toContain('기능 0.9.0');
    cleanup();
    await act(async () => { render(<UpdateNotice api={api()} notify={() => {}} />); });
    expect(screen.queryByRole('button', { name: '바뀌는 점 보기' })).toBeNull();
  });
});
