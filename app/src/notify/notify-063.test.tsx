// 0.6.3 Folio 알림 창과 알림 소리: 소리 설정 저장·Rust 전달·미리 듣기, 메신저 알림 메뉴, 알림 창 글자
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../lib/native', async (orig) => ({ ...(await orig<typeof import('../lib/native')>()), isTauri: true }));

import { DEFAULT_SOUND, normalizeSound, readSound, saveSound, useSoundPrefsSync } from './soundPrefs';
import { SoundSettings } from './SoundSettings';
import { NotifySoundMenu } from '../chat/NotifySoundMenu';
import { readChatNotify } from '../chat/notifyPrefs';
import { contrast, mix } from '../theme/color';
import { buildTokens } from '../theme/engine';
import { builtinTheme } from '../theme/presets';
import { avatarColors, avatarHue, canAct, cardLabel, cardPill, depthOf, relTime, splitMentions, MAX_CARDS } from './popupModel';
import { readStyle, readTone, saveStyle, saveTone, usePopupStyleSync } from './stylePrefs';
import { StyleSettings } from './StyleSettings';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

beforeEach(() => { localStorage.clear(); invoke.mockClear(); });
afterEach(() => cleanup());

describe('알림 소리 설정(이 PC·사용자별)', () => {
  it('비었거나 틀린 값은 기본값으로 채우고 크기는 0~100으로 자른다', () => {
    expect(normalizeSound(null)).toEqual(DEFAULT_SOUND);
    expect(normalizeSound({ regular: 'bell', important: '../evil', volume: 250 })).toEqual({ regular: 'bell', important: DEFAULT_SOUND.important, volume: 100 });
    expect(normalizeSound({ regular: 'none', important: 'knock', volume: -3 })).toEqual({ regular: 'none', important: 'knock', volume: 0 });
    localStorage.setItem(`folio.notify.sound.${ME}`, '{깨짐');
    expect(readSound(ME)).toEqual(DEFAULT_SOUND);
  });

  it('사용자마다 따로 기억한다', () => {
    saveSound(ME, { regular: 'marimba', important: 'bell', volume: 40 });
    expect(readSound(ME)).toEqual({ regular: 'marimba', important: 'bell', volume: 40 });
    expect(readSound(OTHER)).toEqual(DEFAULT_SOUND);
    expect(readSound(ME)).toBe(readSound(ME)); // 같은 값은 같은 객체(useSyncExternalStore)
  });

  it('시작할 때와 바꿀 때 Rust에 알린다', async () => {
    function Probe() { useSoundPrefsSync(ME); return null; }
    render(<Probe />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_set_sound', { prefs: DEFAULT_SOUND }));
    saveSound(ME, { ...DEFAULT_SOUND, volume: 20 });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_set_sound', { prefs: { ...DEFAULT_SOUND, volume: 20 } }));
  });

  it('소리를 고르면 저장하고 미리 들려 준다. 미리 듣기 단추·크기 막대', () => {
    render(<SoundSettings uid={ME} />);
    fireEvent.change(screen.getByLabelText('멘션·DM'), { target: { value: 'bell' } });
    expect(readSound(ME).important).toBe('bell');
    expect(invoke).toHaveBeenLastCalledWith('notify_preview_sound', { id: 'bell', volume: 70 });
    fireEvent.change(screen.getByLabelText('크기'), { target: { value: '35' } });
    expect(readSound(ME).volume).toBe(35);
    fireEvent.click(screen.getByRole('button', { name: '그 밖의 메시지·Folio 알림 소리 미리 듣기' }));
    expect(invoke).toHaveBeenLastCalledWith('notify_preview_sound', { id: 'pop', volume: 35 });
    fireEvent.change(screen.getByLabelText('그 밖의 메시지·Folio 알림'), { target: { value: 'none' } });
    expect((screen.getByRole('button', { name: '그 밖의 메시지·Folio 알림 소리 미리 듣기' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('메신저 알림 메뉴', () => {
  it('켜기·끄기와 소리를 함께 보이고 Esc로 닫는다', () => {
    const onClose = vi.fn();
    render(<NotifySoundMenu uid={ME} x={10} y={10} onClose={onClose} />);
    const box = screen.getByRole('checkbox', { name: '이 PC에서 메신저 알림 받기' });
    expect((box as HTMLInputElement).checked).toBe(true);
    fireEvent.click(box);
    expect(readChatNotify(ME)).toBe(false);
    expect(screen.getByLabelText('멘션·DM')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('알림 창 글자', () => {
  it('종류 이름, 지난 시간, 이름마다 같은 아바타 색', () => {
    expect(cardLabel('mention')).toBe('멘션');
    expect(cardLabel('dm')).toBe('1:1 메시지');
    expect(cardLabel('reply')).toBe('스레드 답글');
    expect(cardLabel('folio')).toBe('Folio 알림');
    expect(cardLabel('info')).toBe('Folio');
    expect(relTime(1000, 20_000)).toBe('방금');
    expect(relTime(0, 5 * 60_000)).toBe('5분 전');
    expect(relTime(0, 2 * 3600_000)).toBe('2시간 전');
    expect(avatarHue('김민재')).toBe(avatarHue('김민재'));
    expect(avatarHue('김민재')).toBeGreaterThanOrEqual(0);
    expect(avatarHue('김민재')).toBeLessThan(360);
  });
});

describe('화이트·다크 알림 창의 글자 대비(WCAG AA)', () => {
  it.each(['folio-light', 'folio-dark'])('%s: 카드 글자·칩·단추·배지가 4.5:1 이상', (id) => {
    const def = builtinTheme(id)!;
    const t = buildTokens(def);
    const [text, surface] = [t['--text'], t['--surface']];
    // popup.css의 카드 바탕: 글래스(어두우면 위쪽이 조금 밝다), 소프트, 미니멀
    const cards = def.scheme === 'dark'
      ? [mix(surface, text, 0.12), surface, mix(t['--bg'], surface, 0.55)]
      : [surface, mix(t['--bg'], surface, 0.97)];
    const pairs: [string, string][] = cards.flatMap((c): [string, string][] => [
      [text, c], [mix(surface, text, 0.8), mix(c, text, 0.06)], [t['--muted'], c],
    ]);
    pairs.push([t['--link'], t['--selection']], [t['--warn'], t['--warn-bg']], [text, t['--surface-2']], [t['--muted'], t['--surface-2']],
      [t['--on-primary'], t['--primary-bg']], [t['--ok'], surface], [t['--danger'], surface], [t['--info'], surface]);
    for (const [fg, bg] of pairs) expect(contrast(fg, bg), `${fg} / ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it('아바타 첫 글자(흰색)는 어떤 이름 색에서도 4.5:1 이상', () => {
    for (let h = 0; h < 360; h++) for (const c of avatarColors(h)) expect(contrast('#FFFFFF', c)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('알림 창 카드 모양', () => {
  it('채널 알약, @멘션 칩, 쌓임 깊이, 최대 5장', () => {
    expect(MAX_CARDS).toBe(5);
    expect(depthOf(4)).toEqual(depthOf(9));
    expect(cardPill({ kind: 'mention', channel: '#기획 · 스레드' })).toBe('#기획 · 스레드');
    expect(cardPill({ kind: 'dm', channel: null })).toBe('메신저');
    expect(cardPill({ kind: 'folio', channel: null })).toBe('Folio 알림');
    expect(splitMentions('@김민성 확인 부탁, mail a@b.c (@박서연)')).toEqual([
      { text: '@김민성', mention: true }, { text: ' 확인 부탁, mail a@b.c (', mention: false },
      { text: '@박서연', mention: true }, { text: ')', mention: false },
    ]);
    expect(splitMentions('<b>@x</b>')).toEqual([{ text: '<b>@x</b>', mention: false }]);
    // 서버 미리보기는 "@[김민성](uuid)"를 "김민성"으로 준다. 멘션 알림이면 내 이름을 칩으로
    expect(splitMentions('김민성 확인 부탁, 김민성님 (김민성)', '김민성')).toEqual([
      { text: '@김민성', mention: true }, { text: ' 확인 부탁, 김민성님 (', mention: false }, { text: '@김민성', mention: true }, { text: ')', mention: false },
    ]);
    expect(splitMentions('a.b* 왔어요', 'a.b*')).toEqual([{ text: '@a.b*', mention: true }, { text: ' 왔어요', mention: false }]);
    expect(depthOf(0)).toEqual({ scale: 1, opacity: 1 });
    expect(depthOf(1).scale).toBeLessThan(1);
    expect(depthOf(2).scale).toBeLessThan(depthOf(1).scale);
    expect(canAct({ chat: null, test: false })).toBe(false);
    expect(canAct({ chat: { channel_id: 1, message_id: 2, thread_root_id: null }, test: false })).toBe(true);
  });
});

describe('알림 창 모양 설정(이 PC·사용자별)', () => {
  it('사용자마다 기억하고 모르는 값은 글래스로, Rust에 알린다', async () => {
    expect(readStyle(ME)).toBe('glass');
    localStorage.setItem(`folio.notify.style.${ME}`, 'neon');
    expect(readStyle(ME)).toBe('glass');
    saveStyle(ME, 'minimal');
    expect(readStyle(ME)).toBe('minimal');
    expect(readStyle(OTHER)).toBe('glass');
    function Probe() { usePopupStyleSync(ME, '김민성'); return null; }
    render(<Probe />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_set_style', { style: 'minimal', tone: 'app', me: '김민성' }));
    saveStyle(ME, 'soft');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_set_style', { style: 'soft', tone: 'app', me: '김민성' }));
  });

  it('색은 앱 테마가 기본이고, 화이트·다크를 사용자마다 기억해 Rust에 알린다', async () => {
    expect(readTone(ME)).toBe('app');
    localStorage.setItem(`folio.notify.tone.${ME}`, 'neon');
    expect(readTone(ME)).toBe('app');
    saveTone(ME, 'light');
    expect(readTone(ME)).toBe('light');
    expect(readTone(OTHER)).toBe('app');
    function Probe() { usePopupStyleSync(ME, '김민성'); return null; }
    render(<Probe />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_set_style', { style: 'glass', tone: 'light', me: '김민성' }));
    saveTone(ME, 'dark');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_set_style', { style: 'glass', tone: 'dark', me: '김민성' }));
  });

  it('설정 화면에서 색을 골라도 모양과 앱 테마는 그대로다', () => {
    render(<StyleSettings uid={ME} me="김민성" />);
    expect(screen.getByRole('radio', { name: '앱 테마 따라가기' }).getAttribute('aria-checked')).toBe('true');
    const before = document.documentElement.getAttribute('style');
    fireEvent.click(screen.getByRole('radio', { name: '다크' }));
    expect(readTone(ME)).toBe('dark');
    expect(readStyle(ME)).toBe('glass');
    expect(screen.getByRole('radio', { name: '다크' }).getAttribute('aria-checked')).toBe('true');
    expect(document.documentElement.getAttribute('style')).toBe(before);
    expect(localStorage.getItem('folio-theme')).toBeNull();
  });

  it('설정 화면에서 고르고 테스트 알림을 띄운다', () => {
    render(<StyleSettings uid={ME} me="김민성" />);
    const soft = screen.getByRole('radio', { name: '소프트 모던' });
    expect(screen.getByRole('radio', { name: '글래스' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(soft);
    expect(readStyle(ME)).toBe('soft');
    expect(soft.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/바로 답장하거나 읽음 처리/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '테스트 알림 보기' }));
    expect(invoke).toHaveBeenLastCalledWith('popup_preview', { me: '김민성' });
  });
});
