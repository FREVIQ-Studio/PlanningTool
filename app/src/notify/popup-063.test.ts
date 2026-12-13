// 0.6.3 알림 창(notify.html) 동작: 글자는 textContent로만, @멘션 칩, 최대 3장, 모양 바꾸기,
// 소프트 모던 빠른 답장·읽음 처리는 카드 ID만 Rust에 보낸다
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PopupCard } from './popupModel';

const invoke = vi.fn(async (cmd: string, _a?: unknown): Promise<unknown> => (cmd === 'popup_cards' ? [] : cmd === 'popup_style' ? 'glass' : undefined));
const handlers = new Map<string, (e: { payload: unknown }) => void>();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, cb: (e: { payload: unknown }) => void) => { handlers.set(name, cb); return () => {}; } }));

let n = 0;
const card = (over: Partial<PopupCard> = {}): PopupCard => ({
  id: ++n, kind: 'mention', title: '박서연', body: '@김민성 <img src=x onerror=alert(1)> 확인해 주세요', path: '/chat/c/2?m=9',
  author: '박서연', channel: '#알림-시험', chat: { channel_id: 2, message_id: 9, thread_root_id: null }, test: false, at_ms: Date.now(), ...over,
});
const emit = (name: string, payload: unknown) => handlers.get(name)!({ payload });
const flush = () => new Promise((r) => setTimeout(r, 0));
const stack = () => document.getElementById('stack')!;
const live = () => [...stack().querySelectorAll('.fn-slot:not(.fn-out)')] as HTMLElement[];

beforeAll(async () => {
  document.body.innerHTML = '<main id="stack" class="fn-stack"></main>';
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q })) as unknown as typeof window.matchMedia;
  await import('./popup');
  await flush();
});
beforeEach(() => { invoke.mockClear(); for (const s of live()) s.querySelector<HTMLButtonElement>('.fn-close')!.click(); });
afterAll(() => { document.body.innerHTML = ''; });

describe('알림 창', () => {
  it('서버 글자는 HTML로 해석하지 않고, @멘션은 칩, 채널 알약과 종류 배지를 보인다', () => {
    emit('popup://add', card());
    const s = live().at(-1)!;
    expect(s.querySelector('img')).toBeNull();
    expect(s.querySelector('.fn-body')!.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(s.querySelector('.fn-chip')!.textContent).toBe('@김민성');
    expect(s.querySelector('.fn-pill')!.textContent).toBe('#알림-시험');
    expect(s.querySelector('.fn-name')!.textContent).toBe('박서연');
    expect(s.classList.contains('fn-kind-mention')).toBe(true);
    expect(s.querySelector('.fn-badge')!.textContent).toBe('@');
  });

  it('최대 5장, 여섯째가 오면 맨 위(가장 오래된) 것부터 닫고, 위로 갈수록 작고 흐리다', () => {
    const first = card({ kind: 'reply' });
    emit('popup://add', first);
    for (let i = 0; i < 5; i++) emit('popup://add', card({ kind: i % 2 ? 'dm' : 'reply' }));
    expect(live()).toHaveLength(5);
    expect(invoke).toHaveBeenCalledWith('popup_dismiss', { id: first.id });
    const depth = live().map((s) => [Number(s.style.getPropertyValue('--fn-depth')), Number(s.style.getPropertyValue('--fn-fade'))]);
    expect(depth[4]).toEqual([1, 1]);
    for (let i = 0; i < 4; i++) {
      expect(depth[i][0]).toBeLessThan(depth[i + 1][0]);
      expect(depth[i][1]).toBeLessThan(depth[i + 1][1]);
    }
    // 마우스를 올리면 쌓인 카드가 또렷해지도록 표시(CSS .fn-hover)
    stack().dispatchEvent(new MouseEvent('mouseenter'));
    expect(stack().classList.contains('fn-hover')).toBe(true);
    stack().dispatchEvent(new MouseEvent('mouseleave'));
    expect(stack().classList.contains('fn-hover')).toBe(false);
  });

  it('모양을 바꾸면 바로 적용한다(모르는 값은 글래스). 멘션 알림은 내 이름을 칩으로', () => {
    emit('popup://style', { style: 'minimal', me: '김민성' });
    expect(document.documentElement.dataset.style).toBe('minimal');
    emit('popup://style', { style: 'nope', me: '김민성' });
    expect(document.documentElement.dataset.style).toBe('glass');
    emit('popup://add', card({ body: '김민성 확인해 주세요' }));
    expect(live().at(-1)!.querySelector('.fn-chip')!.textContent).toBe('@김민성');
    emit('popup://add', card({ kind: 'dm', body: '김민성 확인해 주세요' }));
    expect(live().at(-1)!.querySelector('.fn-chip')).toBeNull();
  });

  it('화이트·다크는 이 창의 색만 바꾸고, 떠 있는 카드를 남긴 채 앱 테마로 돌아온다', () => {
    const root = document.documentElement;
    const surface = () => root.style.getPropertyValue('--surface');
    const theme = (id: string) => {
      localStorage.setItem('folio-theme', JSON.stringify({ v: 1, mode: 'manual', themeId: id }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'folio-theme' }));
    };
    emit('popup://add', card());
    theme('harbor'); // 어두운 앱 테마
    expect([root.dataset.theme, surface()]).toEqual(['dark', '#25333A']);
    const saved = localStorage.getItem('folio-theme');
    emit('popup://style', { style: 'soft', tone: 'light', me: null });
    expect([root.dataset.theme, root.dataset.style, surface()]).toEqual(['light', 'soft', '#FFFFFF']);
    expect(live()).toHaveLength(1);
    expect(localStorage.getItem('folio-theme')).toBe(saved);
    emit('popup://style', { style: 'soft', tone: 'dark', me: null });
    expect([root.dataset.theme, surface()]).toEqual(['dark', '#171B23']);
    theme('warm-paper'); // 앱 테마를 밝게 바꿔도 다크로 남는다
    expect([root.dataset.theme, surface()]).toEqual(['dark', '#171B23']);
    emit('popup://style', { style: 'soft', tone: 'app', me: null });
    expect([root.dataset.theme, surface()]).toEqual(['light', '#FFFCF6']);
    emit('popup://style', { style: 'soft', tone: 'nope', me: null }); // 모르는 값은 앱 테마
    expect(surface()).toBe('#FFFCF6');
  });

  it('빠른 답장: 초점을 잠시 받고 카드 ID와 글만 보낸다', async () => {
    emit('popup://style', { style: 'soft', me: '김민성' });
    const c = card();
    emit('popup://add', c);
    const s = live().at(-1)!;
    s.querySelector<HTMLButtonElement>('.fn-act-reply')!.click();
    expect(invoke).toHaveBeenCalledWith('popup_focus', { on: true });
    const input = s.querySelector<HTMLInputElement>('.fn-reply-input')!;
    expect(input.closest('form')!.hidden).toBe(false);
    input.value = '  확인했습니다 ';
    s.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(invoke).toHaveBeenCalledWith('popup_reply', { id: c.id, text: '확인했습니다' });
    expect(s.querySelector('.fn-note')!.textContent).toBe('답장을 보냈습니다');
    // 답장 중에는 카드를 눌러도 본 창을 열지 않는다
    expect(invoke).not.toHaveBeenCalledWith('popup_open', expect.anything());
  });

  it('읽음 처리는 popup_mark_read, 실패하면 이유를 보인다. 미리 보기 카드는 보내지 않는다', async () => {
    emit('popup://style', { style: 'soft', me: '김민성' });
    const c = card();
    emit('popup://add', c);
    const s = live().at(-1)!;
    s.querySelector<HTMLButtonElement>('.fn-act-read')!.click();
    await flush();
    expect(invoke).toHaveBeenCalledWith('popup_mark_read', { id: c.id });
    expect(s.classList.contains('fn-out')).toBe(true);

    invoke.mockImplementationOnce(async () => { throw { kind: 'network', message: '서버에 닿지 않습니다.' }; });
    const d = card();
    emit('popup://add', d);
    const t = live().at(-1)!;
    t.querySelector<HTMLButtonElement>('.fn-act-read')!.click();
    await flush();
    expect(t.querySelector('.fn-note')!.textContent).toBe('서버에 닿지 않습니다.');

    invoke.mockClear();
    const p = card({ test: true, chat: null });
    emit('popup://add', p);
    live().at(-1)!.querySelector<HTMLButtonElement>('.fn-act-read')!.click();
    expect(invoke).not.toHaveBeenCalledWith('popup_mark_read', expect.anything());
    expect(invoke).toHaveBeenCalledWith('popup_dismiss', { id: p.id });
  });

  it('카드를 누르면 popup_open, 메신저가 아닌 알림에는 답장 단추가 없다', () => {
    const f = card({ kind: 'folio', chat: null, author: null, channel: null, title: 'Folio 알림 테스트' });
    emit('popup://add', f);
    const s = live().at(-1)!;
    expect(s.querySelector('.fn-actions')).toBeNull();
    expect(s.querySelector('.fn-pill')!.textContent).toBe('Folio 알림');
    s.click();
    expect(invoke).toHaveBeenCalledWith('popup_open', { id: f.id });
  });

  it('화면 공유가 시작되면(popup://clear) 떠 있는 카드를 바로 치우고, 다음 알림은 다시 뜬다', () => {
    emit('popup://add', card());
    emit('popup://add', card());
    emit('popup://clear', null);
    expect(stack().children).toHaveLength(0);
    expect(invoke).toHaveBeenCalledWith('popup_layout', { height: 0 });
    emit('popup://add', card());
    expect(live()).toHaveLength(1);
  });
});
