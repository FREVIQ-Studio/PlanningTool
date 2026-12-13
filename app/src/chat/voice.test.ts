import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceClient, tokenAllowsScreenShare, voiceErrorText, type RoomLike } from './voice';
import { resetVoicePrefsCache, setStreamVolume, setUserVolume, setVoicePrefs } from '../voice/prefs';

function fakeRoom(opts: { fail?: Error } = {}) {
  const calls: string[] = [];
  let h: Parameters<RoomLike['on']>[0] | null = null;
  const room: RoomLike = {
    connect: vi.fn(async (url: string, token: string) => { calls.push(`connect ${url} ${token}`); if (opts.fail) throw opts.fail; }),
    disconnect: vi.fn(async () => { calls.push('disconnect'); }),
    setMicEnabled: vi.fn(async (on: boolean) => { calls.push(`mic ${on}`); }),
    setOutputMuted: vi.fn((m: boolean) => { calls.push(`out ${m}`); }),
    on: (x) => { h = x; },
  };
  return { room, calls, fire: () => h! };
}

function client(rooms: ReturnType<typeof fakeRoom>[]) {
  const joins: number[] = [];
  const v = new VoiceClient({
    relay: async () => ({ ws_base: 'ws://127.0.0.1:5000/sec' }),
    join: async (id) => { joins.push(id); return { token: `tok${id}` }; },
    createRoom: async () => rooms.shift()!.room,
  });
  return { v, joins };
}

describe('voice client', () => {
  it('joins through the relay with the server token and turns the mic on', async () => {
    const r = fakeRoom();
    const { v } = client([r]);
    const seen: string[] = [];
    v.subscribe(() => seen.push(v.get().phase));
    await v.join(7);
    expect(r.calls).toEqual(['connect ws://127.0.0.1:5000/sec tok7', 'mic true', 'out false']);
    expect(v.get()).toMatchObject({ channelId: 7, phase: 'connected', muted: false });
    expect(seen).toContain('connecting');
    r.fire().speaking(['u1']);
    expect(v.get().speaking).toEqual(['u1']);
  });

  it('moves to another channel and leaves the first room', async () => {
    const a = fakeRoom();
    const b = fakeRoom();
    const { v } = client([a, b]);
    await v.join(1);
    await v.join(2);
    expect(a.calls.at(-1)).toBe('disconnect');
    expect(v.get().channelId).toBe(2);
    await v.join(2); // 이미 있으면 그대로
    expect(b.calls.filter((c) => c.startsWith('connect'))).toHaveLength(1);
  });

  it('mute and deafen: deafen also silences the mic, unmuting undeafens', async () => {
    const r = fakeRoom();
    const { v } = client([r]);
    await v.join(3);
    await v.toggleDeafen();
    expect(v.get()).toMatchObject({ deafened: true, muted: false });
    expect(r.calls.slice(-2)).toEqual(['out true', 'mic false']);
    await v.toggleMute();
    expect(v.get()).toMatchObject({ muted: true, deafened: true });
    await v.toggleMute();
    expect(v.get()).toMatchObject({ muted: false, deafened: false });
    expect(r.calls.slice(-2)).toEqual(['out false', 'mic true']);
  });

  it('keeps mute across joins and reports failures in plain words', async () => {
    const ok = fakeRoom();
    const bad = fakeRoom({ fail: new Error('could not establish pc connection') });
    const { v } = client([ok, bad]);
    await v.toggleMute();
    await v.join(4);
    expect(ok.calls).not.toContain('mic true');
    await v.join(5);
    expect(v.get()).toMatchObject({ phase: 'error', channelId: 5, muted: true });
    expect(v.get().error).toContain('UDP 7882');
    expect(bad.calls).toContain('disconnect');
    await v.leave();
    expect(v.get()).toMatchObject({ phase: 'idle', channelId: null, muted: true });
  });

  it('goes idle when the server removes us', async () => {
    const r = fakeRoom();
    const { v } = client([r]);
    await v.join(6);
    r.fire().disconnected('PARTICIPANT_REMOVED');
    expect(v.get()).toMatchObject({ phase: 'idle', channelId: null, error: '음성 채널에서 나왔습니다.' });
  });

  it('maps server reasons', () => {
    expect(voiceErrorText({ kind: 'http', status: 503, message: 'x', details: { reason: 'voice_unavailable' } })).toContain('음성 기능');
    expect(voiceErrorText(new Error('NotAllowedError: Permission denied'))).toContain('마이크');
  });
});

function jwt(video: Record<string, unknown>): string {
  const b = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b({ alg: 'HS256' })}.${b({ sub: 'me', video })}.sig`;
}

function richRoom() {
  const base = fakeRoom();
  const extra: string[] = [];
  let resolve: ((id: string) => number) | null = null;
  let stream: ((id: string) => number) | null = null;
  const room: RoomLike = {
    ...base.room,
    setVolumes: (fn, s) => { resolve = fn; stream = s; extra.push('volumes'); },
    setWatching: (id, on) => { extra.push(`watch ${id} ${on}`); },
    setOutputDevice: vi.fn(async (id: string) => { extra.push(`device ${id}`); }),
    setTalk: (open) => { extra.push(`talk ${open}`); },
    setScreenShare: vi.fn(async (on: boolean) => { extra.push(`screen ${on}`); }),
  };
  return { room, calls: base.calls, extra, fire: base.fire, vol: (id: string) => resolve!(id), streamVol: (id: string) => stream!(id) };
}

describe('voice client 0.7.x', () => {
  beforeEach(() => { localStorage.clear(); resetVoicePrefsCache(); });

  function rich(token: string) {
    const r = richRoom();
    const sounds: string[] = [];
    let held: ((h: boolean) => void) | null = null;
    const v = new VoiceClient({
      relay: async () => ({ ws_base: 'ws://x' }),
      join: async () => ({ token }),
      createRoom: async () => r.room,
      sound: (k) => sounds.push(k),
      ptt: (onHeld) => { held = onHeld; return () => { held = null; }; },
    });
    return { v, r, sounds, press: (h: boolean) => held?.(h), hasPtt: () => held !== null };
  }

  it('keeps stream sound apart from the voice of the same person', async () => {
    const { v, r } = rich(jwt({ canPublish: true }));
    await v.join(1);
    setVoicePrefs({ outputVolume: 50 });
    setUserVolume('u2', { volume: 0 });
    setStreamVolume('u2', { volume: 60 });
    expect(r.vol('u2')).toBe(0);
    expect(r.streamVol('u2')).toBeCloseTo(0.3);
    // 나에게만 음소거는 공유 소리에도 앞선다. 풀면 정해 둔 값으로 돌아온다
    setUserVolume('u2', { muted: true });
    expect(r.streamVol('u2')).toBe(0);
    setUserVolume('u2', { muted: false });
    expect(r.streamVol('u2')).toBeCloseTo(0.3);
    await v.toggleDeafen();
    expect(r.streamVol('u2')).toBe(0);
    v.setWatching('TR_1', false);
    expect(r.extra.at(-1)).toBe('watch TR_1 false');
  });

  it('applies per-user volume, output volume and deafen', async () => {
    setUserVolume('u2', { volume: 150 });
    setUserVolume('u3', { muted: true });
    setVoicePrefs({ outputVolume: 50 });
    const { v, r } = rich(jwt({ canPublish: true }));
    await v.join(1);
    expect(r.vol('u1')).toBeCloseTo(0.5);
    expect(r.vol('u2')).toBeCloseTo(0.75);
    expect(r.vol('u3')).toBe(0);
    await v.toggleDeafen();
    expect(r.vol('u2')).toBe(0);
    // 설정을 바꾸면 방에 다시 알린다
    await v.toggleDeafen();
    const before = r.extra.filter((x) => x === 'volumes').length;
    setUserVolume('u2', { volume: 200 });
    expect(r.extra.filter((x) => x === 'volumes').length).toBeGreaterThan(before);
    expect(r.vol('u2')).toBeCloseTo(1);
  });

  it('push-to-talk opens the mic only while the key is held', async () => {
    setVoicePrefs({ talkMode: 'ptt', pttKey: 'F8', outputDeviceId: 'spk' });
    const { v, r, press, hasPtt } = rich(jwt({}));
    await v.join(1);
    expect(r.extra).toContain('device spk');
    expect(r.extra).toContain('talk false');
    press(true);
    expect(v.get().pttHeld).toBe(true);
    expect(r.extra.at(-1)).toBe('talk true');
    press(false);
    expect(r.extra.at(-1)).toBe('talk false');
    await v.leave();
    expect(hasPtt()).toBe(false);
  });

  it('plays join and leave sounds', async () => {
    const { v, r, sounds } = rich(jwt({}));
    await v.join(1);
    r.fire().participantJoined?.('u2');
    r.fire().participantLeft?.('u2');
    await v.toggleMute();
    await v.leave();
    expect(sounds).toEqual(['selfJoin', 'join', 'leave', 'mute', 'selfLeave']);
  });

  it('toggles mic and headset from the shortcut keys only while in a room, with different sounds', async () => {
    const r = richRoom();
    const sounds: string[] = [];
    let press: ((w: 'mute' | 'deafen') => void) | null = null;
    let fail: ((m: string | null) => void) | null = null;
    const v = new VoiceClient({
      relay: async () => ({ ws_base: 'ws://x' }), join: async () => ({ token: jwt({}) }), createRoom: async () => r.room, sound: (k) => sounds.push(k),
      toggleKeys: (on, err) => { press = on; fail = err; return () => { press = null; }; },
    });
    expect(press).toBeNull();
    await v.join(1);
    press!('mute');
    expect(v.get()).toMatchObject({ muted: true, deafened: false });
    press!('mute');
    press!('deafen');
    expect(v.get()).toMatchObject({ muted: false, deafened: true });
    press!('deafen');
    expect(sounds).toEqual(['selfJoin', 'mute', 'unmute', 'deafen', 'undeafen']);
    fail!('이미 쓰는 키');
    expect(v.get().error).toBe('이미 쓰는 키');
    fail!(null);
    expect(v.get().error).toBeNull();
    await v.leave();
    expect(press).toBeNull();
  });

  it('keeps who turned off their mic or headset and forgets it on leave', async () => {
    const { v, r } = rich(jwt({}));
    await v.join(1);
    r.fire().peers?.({ u2: { muted: true, deafened: false }, u3: { muted: true, deafened: true } });
    expect(v.get().peers.u3).toEqual({ muted: true, deafened: true });
    await v.leave();
    expect(v.get().peers).toEqual({});
  });

  it('screen share follows the token and the room', async () => {
    const old = rich(jwt({ canPublishSources: ['microphone'] }));
    await old.v.join(1);
    expect(old.v.get().canScreenShare).toBe(false);
    await old.v.startScreenShare();
    expect(old.r.extra).not.toContain('screen true');

    const { v, r } = rich(jwt({ canPublishSources: ['microphone', 'screen_share', 'screen_share_audio'] }));
    await v.join(2);
    expect(v.get().canScreenShare).toBe(true);
    await v.toggleScreenShare();
    expect(v.get().screenSharing).toBe(true);
    expect(r.extra).toContain('screen true');
    r.fire().screenShareEnded?.();
    expect(v.get().screenSharing).toBe(false);
    // 고르기 창을 닫으면 오류를 보이지 않는다
    (r.room.setScreenShare as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }));
    await v.startScreenShare();
    expect(v.get()).toMatchObject({ screenSharing: false, error: null });
    const share = { id: 't1', identity: 'u2', local: false, hasAudio: true, attach: () => {}, detach: () => {} };
    r.fire().screens?.([share]);
    expect(v.get().screens).toEqual([share]);
    await v.leave();
    expect(v.get().screens).toEqual([]);
  });

  it('reads screen-share permission from the token', () => {
    expect(tokenAllowsScreenShare(jwt({ canPublish: true }))).toBe(true);
    expect(tokenAllowsScreenShare(jwt({ canPublishSources: ['microphone'] }))).toBe(false);
    expect(tokenAllowsScreenShare(jwt({ canPublish: false, canPublishSources: ['screen_share'] }))).toBe(false);
    expect(tokenAllowsScreenShare('garbage')).toBe(false);
  });
});
