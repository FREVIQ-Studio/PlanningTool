import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, PREFS_KEY, USERS_KEY, effectiveVolume, getUserVolume, getVoicePrefs, micConstraints, normalizePrefs, resetVoicePrefsCache, setUserVolume, setVoicePrefs, subscribeVoicePrefs } from './prefs';
import { autoThreshold, initialGate, rmsDb, stepGate } from './gate';
import { comboFromEvent, comboLabel, pttKeyProblem } from './ptt';

beforeEach(() => { localStorage.clear(); resetVoicePrefsCache(); });

describe('voice prefs', () => {
  it('fixes bad stored values and keeps them on this PC', () => {
    expect(normalizePrefs({ inputVolume: 900, outputVolume: -5, sensitivityDb: -300, talkMode: 'x', pttKey: '', sounds: 'yes' }))
      .toMatchObject({ inputVolume: 200, outputVolume: 0, sensitivityDb: -100, talkMode: 'voice', pttKey: null, sounds: true });
    localStorage.setItem(PREFS_KEY, '{broken');
    expect(getVoicePrefs()).toEqual(DEFAULT_PREFS);
    let n = 0;
    const off = subscribeVoicePrefs(() => n++);
    setVoicePrefs({ inputDeviceId: 'mic2', noiseSuppression: false });
    off();
    expect(n).toBe(1);
    resetVoicePrefsCache();
    expect(getVoicePrefs()).toMatchObject({ inputDeviceId: 'mic2', noiseSuppression: false });
    expect(micConstraints(getVoicePrefs())).toMatchObject({ deviceId: { exact: 'mic2' }, noiseSuppression: false, echoCancellation: true });
    expect(micConstraints(DEFAULT_PREFS)).not.toHaveProperty('deviceId');
  });

  it('stores per-user volume and mute, dropping defaults', () => {
    setUserVolume('u1', { volume: 250 });
    setUserVolume('u2', { muted: true });
    expect(getUserVolume('u1')).toEqual({ volume: 200, muted: false });
    resetVoicePrefsCache();
    expect(JSON.parse(localStorage.getItem(USERS_KEY)!)).toEqual({ u1: { volume: 200, muted: false }, u2: { volume: 100, muted: true } });
    setUserVolume('u2', { muted: false });
    expect(Object.keys(JSON.parse(localStorage.getItem(USERS_KEY)!))).toEqual(['u1']);
    expect(getUserVolume('nobody')).toEqual({ volume: 100, muted: false });
  });

  it('combines output, user volume, mute and deafen', () => {
    expect(effectiveVolume({ outputVolume: 200 }, { volume: 200, muted: false }, false)).toBe(4);
    expect(effectiveVolume({ outputVolume: 100 }, { volume: 50, muted: false }, false)).toBe(0.5);
    expect(effectiveVolume({ outputVolume: 100 }, { volume: 100, muted: true }, false)).toBe(0);
    expect(effectiveVolume({ outputVolume: 100 }, { volume: 100, muted: false }, true)).toBe(0);
  });
});

describe('input sensitivity gate', () => {
  const tone = (amp: number) => Float32Array.from({ length: 480 }, (_, i) => amp * Math.sin(i / 3));
  it('measures loudness in dB', () => {
    expect(rmsDb(new Float32Array(10))).toBe(-100);
    expect(rmsDb(tone(1))).toBeCloseTo(-3, 0);
    expect(rmsDb(tone(0.01))).toBeCloseTo(-43, 0);
  });

  it('manual threshold opens above it and holds briefly', () => {
    let s = initialGate();
    s = stepGate(s, -60, 0, { auto: false, thresholdDb: -40 });
    expect(s.open).toBe(false);
    s = stepGate(s, -30, 20, { auto: false, thresholdDb: -40 });
    expect(s.open).toBe(true);
    s = stepGate(s, -70, 200, { auto: false, thresholdDb: -40 });
    expect(s.open).toBe(true);
    s = stepGate(s, -70, 400, { auto: false, thresholdDb: -40 });
    expect(s.open).toBe(false);
  });

  it('auto threshold follows the noise floor', () => {
    let s = initialGate();
    for (let t = 0; t < 2000; t += 20) s = stepGate(s, -55, t, { auto: true, thresholdDb: 0 });
    expect(s.open).toBe(false);
    expect(autoThreshold(s.floorDb)).toBeGreaterThan(-55);
    s = stepGate(s, -25, 2020, { auto: true, thresholdDb: 0 });
    expect(s.open).toBe(true);
    // 말하는 동안 바닥이 말소리를 따라 올라가지 않는다
    for (let t = 2040; t < 4000; t += 20) s = stepGate(s, -25, t, { auto: true, thresholdDb: 0 });
    expect(s.floorDb).toBeLessThan(-40);
  });
});

describe('push-to-talk keys', () => {
  const ev = (code: string, m: Partial<KeyboardEvent> = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...m });
  it('builds shortcut names from key presses', () => {
    expect(comboFromEvent(ev('F8'))).toBe('F8');
    expect(comboFromEvent(ev('KeyV', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+V');
    expect(comboFromEvent(ev('Digit1', { altKey: true }))).toBe('Alt+1');
    expect(comboFromEvent(ev('ControlLeft', { ctrlKey: true }))).toBeNull();
    expect(comboLabel('Backquote')).toBe('`');
    expect(comboLabel(null)).toBe('정하지 않음');
  });

  it('refuses keys that would break typing (same rule as Rust parse_ptt)', () => {
    for (const ok of ['F8', 'Backquote', 'CapsLock', 'Ctrl+Space', 'Alt+V', 'Shift+F13', 'Numpad0']) expect(pttKeyProblem(ok)).toBeNull();
    for (const bad of ['V', 'Space', 'Shift+V', 'Enter', 'Hyper+V', '']) expect(pttKeyProblem(bad)).not.toBeNull();
  });
});
