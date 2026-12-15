// 알림을 막을지 정하는 곳(gate.ts)과 화면 공유 연동: 공유가 어떻게 끝나도 알림이 돌아와야 한다
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../lib/native', async (orig) => ({ ...(await orig<typeof import('../lib/native')>()), isTauri: true }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: ME, display_name: '김민성' } }) }));
const voice = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('../chat/ChatProvider', () => ({ useChatController: () => (voice.client ? {} : null) }));
vi.mock('../chat/voice', async (orig) => ({ ...(await orig<typeof import('../chat/voice')>()), voiceClient: () => voice.client }));

import { VoiceClient, idleVoice, type RoomLike, type ScreenShare } from '../chat/voice';
import { OPEN_GATE, decideGate, gateAllows } from './gate';
import { DEFAULT_GATE_PREFS, normalizeGatePrefs, readGatePrefs, saveGatePrefs } from './gatePrefs';
import { currentGate, isSharing, useNotifyGateSync } from './gateStore';
import { GateSettings } from './GateSettings';

const ME = '11111111-1111-4111-8111-111111111111';
const token = `h.${btoa(JSON.stringify({ video: { canPublish: true } }))}.s`;
type Handlers = Parameters<RoomLike['on']>[0];

function sharingClient() {
  let h!: Handlers;
  const room: RoomLike = {
    connect: async () => {}, disconnect: async () => {}, setMicEnabled: async () => {}, setOutputMuted: () => {},
    setScreenShare: async () => {}, on: (x) => { h = x; },
  };
  const client = new VoiceClient({ relay: async () => ({ ws_base: 'ws://x' }), join: async () => ({ token }), createRoom: async () => room });
  return { client, fire: () => h };
}
function Probe() { useNotifyGateSync(ME); return null; }
const gateCalls = () => invoke.mock.calls.filter((c) => c[0] === 'notify_set_gate').map((c) => (c[1] as { gate: unknown }).gate);

beforeEach(() => { localStorage.clear(); invoke.mockClear(); voice.client = null; });
afterEach(() => cleanup());

describe('막을지 정하기', () => {
  it('까닭이 없으면 모두 통과', () => {
    expect(decideGate({ sharing: false, quiet: null })).toEqual(OPEN_GATE);
    expect(gateAllows(OPEN_GATE, 'other')).toBe(true);
  });
  it('조용한 시간: 멘션·전화 허용을 따로 따르고, 떠 있는 알림은 내리지 않는다', () => {
    const g = decideGate({ sharing: false, quiet: { allowMentions: true, allowCalls: false } });
    expect(g).toEqual({ popup: false, mention: true, ring: false, callWindow: false, clear: false, reasons: ['quiet'] });
    expect([gateAllows(g, 'mention'), gateAllows(g, 'other')]).toEqual([true, false]);
    expect(decideGate({ sharing: false, quiet: { allowMentions: false, allowCalls: true } })).toMatchObject({ mention: false, ring: true, callWindow: true });
  });
  it('겹치면 더 엄한 쪽을 따른다', () => {
    const g = decideGate({ sharing: true, quiet: { allowMentions: true, allowCalls: true } });
    expect(g).toEqual({ popup: false, mention: false, ring: false, callWindow: true, clear: true, reasons: ['sharing', 'quiet'] });
    expect(decideGate({ sharing: true, quiet: { allowMentions: true, allowCalls: false } }).callWindow).toBe(false);
  });
  it('화면 공유 중에는 멘션까지 막고 떠 있는 것도 내린다. 전화는 소리 없이 창만 띄운다', () => {
    const g = decideGate({ sharing: true, quiet: null });
    expect(g).toEqual({ popup: false, mention: false, ring: false, callWindow: true, clear: true, reasons: ['sharing'] });
    expect(gateAllows(g, 'mention')).toBe(false);
  });
});

describe('화면 공유 연동', () => {
  it('공유 시작에 막고, 중지·Windows 중지 단추·연결 끊김·나가기에 돌아온다', async () => {
    const { client, fire } = sharingClient();
    voice.client = client;
    render(<Probe />);
    const start = async () => {
      await act(async () => { await client.join(Math.random()); await client.startScreenShare(); });
      expect(currentGate().reasons).toEqual(['sharing']);
      expect(gateCalls().at(-1)).toEqual({ popup: false, mention: false, ring: false, clear: true });
    };
    const ends: (() => unknown)[] = [
      () => client.stopScreenShare(),
      () => fire().screenShareEnded!(),
      () => fire().disconnected('서버가 끊음'),
      () => client.leave(),
    ];
    for (const end of ends) {
      await start();
      await act(async () => { await end(); });
      expect(currentGate()).toEqual(OPEN_GATE);
      expect(gateCalls().at(-1)).toEqual({ popup: true, mention: true, ring: true, clear: false });
    }
  });

  it('다시 연결하는 동안에는 계속 막고, 화면을 떠나면(로그아웃) 푼다', async () => {
    const { client, fire } = sharingClient();
    voice.client = client;
    const r = render(<Probe />);
    await act(async () => { await client.join(1); await client.startScreenShare(); });
    act(() => fire().reconnecting());
    expect(currentGate().popup).toBe(false);
    r.unmount();
    expect(currentGate()).toEqual(OPEN_GATE);
  });

  it('남의 화면만 보일 때는 막지 않는다', () => {
    const s = (local: boolean) => ({ id: '1', identity: 'u', local, hasAudio: false, attach() {}, detach() {} }) satisfies ScreenShare;
    expect(isSharing({ ...idleVoice, screens: [s(false)] })).toBe(false);
    expect(isSharing({ ...idleVoice, screens: [s(true)] })).toBe(true);
    expect(isSharing({ ...idleVoice, screenSharing: true })).toBe(true);
  });

  it('설정에서 끄면 공유 중에도 막지 않고, 공유 중에 바꿔도 바로 따른다', async () => {
    const { client } = sharingClient();
    voice.client = client;
    render(<><Probe /><GateSettings /></>);
    await act(async () => { await client.join(1); await client.startScreenShare(); });
    expect(currentGate().popup).toBe(false);
    const box = screen.getByRole('checkbox', { name: /화면을 공유하는 동안/ }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(readGatePrefs(ME).hideWhileSharing).toBe(false);
    expect(currentGate()).toEqual(OPEN_GATE);
  });
});

describe('설정 값', () => {
  it('비었거나 틀린 값은 기본값(켬)', () => {
    expect(normalizeGatePrefs(null)).toEqual(DEFAULT_GATE_PREFS);
    expect(normalizeGatePrefs({ quiet: { enabled: true, rules: [{ days: [9, 3, 1], start: '22:00', end: '07:00' }, { days: [1], start: '25:00', end: '07:00' }, null] }, digest: { time: '9시' } })).toEqual({
      ...DEFAULT_GATE_PREFS, quiet: { ...DEFAULT_GATE_PREFS.quiet, enabled: true, rules: [{ days: [1, 3], start: '22:00', end: '07:00' }] },
    });
    expect(normalizeGatePrefs({ hideWhileSharing: 'x' }).hideWhileSharing).toBe(true);
    saveGatePrefs(ME, { hideWhileSharing: false });
    expect(readGatePrefs(ME)).toBe(readGatePrefs(ME));
  });
});
