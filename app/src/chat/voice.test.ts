import { describe, expect, it, vi } from 'vitest';
import { VoiceClient, voiceErrorText, type RoomLike } from './voice';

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
