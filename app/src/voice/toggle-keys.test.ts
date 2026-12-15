// 마이크·헤드셋 끄기 단축키: 앱에서 Rust에 걸고 푸는 순서, 겹치는 키, 실패 알림
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string, _args?: unknown): Promise<void> => {}),
  fire: null as ((p: string) => void) | null,
}));
vi.mock('../lib/native', () => ({ isTauri: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_e: string, fn: (e: { payload: string }) => void) => { tauri.fire = (p) => fn({ payload: p }); return () => { tauri.fire = null; }; },
}));

import { resetVoicePrefsCache, setVoicePrefs } from './prefs';
import { startToggleKeys } from './toggleKeys';

const settle = () => new Promise((r) => setTimeout(r, 20));
const sent = () => tauri.invoke.mock.calls.map(([, a]) => Object.values(a as object));

beforeEach(() => { localStorage.clear(); resetVoicePrefsCache(); tauri.invoke.mockReset().mockResolvedValue(undefined); });
afterEach(async () => { await settle(); tauri.fire = null; });

describe('mic and headset shortcuts (app)', () => {
  it('takes no key until one is set, and lets go on stop', async () => {
    const on = vi.fn();
    const stop = startToggleKeys(on);
    await settle();
    expect(tauri.invoke).not.toHaveBeenCalled();
    setVoicePrefs({ muteKey: 'F9' });
    await settle();
    expect(tauri.invoke).toHaveBeenCalledWith('set_voice_toggle_shortcut', { which: 'mute', combo: 'F9' });
    tauri.fire!('mute');
    tauri.fire!('volume');
    expect(on.mock.calls).toEqual([['mute']]);
    stop();
    await settle();
    expect(sent()).toEqual([['mute', 'F9'], ['mute', null]]);
    expect(tauri.fire).toBeNull();
  });

  it('releases before taking when the two keys trade places', async () => {
    setVoicePrefs({ muteKey: 'F9', deafenKey: 'F10' });
    const stop = startToggleKeys(vi.fn());
    await settle();
    tauri.invoke.mockClear();
    setVoicePrefs({ muteKey: 'F10', deafenKey: 'F9' });
    await settle();
    expect(sent()).toEqual([['mute', null], ['deafen', null], ['mute', 'F10'], ['deafen', 'F9']]);
    stop();
  });

  it('gives way to push-to-talk on the same key', async () => {
    setVoicePrefs({ talkMode: 'ptt', pttKey: 'F8', muteKey: 'F8' });
    const stop = startToggleKeys(vi.fn());
    await settle();
    expect(tauri.invoke).not.toHaveBeenCalled();
    stop();
  });

  it('reports a key that is already taken and clears it once a free key works', async () => {
    const err = vi.fn();
    tauri.invoke.mockRejectedValueOnce('이미 쓰는 키입니다');
    setVoicePrefs({ deafenKey: 'F9' });
    const stop = startToggleKeys(vi.fn(), err);
    await settle();
    expect(err).toHaveBeenLastCalledWith('헤드셋 끄기 단축키를 켜지 못했습니다: 이미 쓰는 키입니다');
    setVoicePrefs({ deafenKey: 'F10' });
    await settle();
    expect(err).toHaveBeenLastCalledWith(null);
    stop();
  });
});
