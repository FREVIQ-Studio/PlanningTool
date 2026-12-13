// DM 통화(0.7.1): 통화 상태 관리, 통화 창에 보낼 내용, 통화 창 화면
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CallInfo } from './protocol';
import { idleVoice, type VoiceState } from './voice';
import {
  CallManager, callErrorText, callWindowView, DEFAULT_FLOAT, isCallAction, readFloatPrefs, saveFloatPrefs,
  type CallAction, type CallRoute, type ViewInput, type VoiceLike,
} from './calls';
import { CallCard, fmtElapsed } from '../call/CallCard';

afterEach(cleanup);

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const CAT = '33333333-3333-4333-8333-333333333333';
const T0 = Date.parse('2026-12-11T05:00:00.000Z');

function call(over: Partial<CallInfo> = {}): CallInfo {
  return {
    id: 'c1', channel_id: 9, caller_id: BOB, state: 'ringing', invited_ids: [ME], declined_ids: [],
    started_at: new Date(T0).toISOString(), answered_at: null, ...over,
  };
}

function fakeVoice() {
  let s: VoiceState = idleVoice;
  const ls = new Set<() => void>();
  const log: string[] = [];
  const set = (p: Partial<VoiceState>) => { s = { ...s, ...p }; for (const f of ls) f(); };
  const v: VoiceLike = {
    get: () => s,
    subscribe: (f) => { ls.add(f); return () => ls.delete(f); },
    join: vi.fn(async (id: number) => { log.push(`join ${id}`); set({ channelId: id, phase: 'connected' }); }),
    leave: vi.fn(async () => { log.push('leave'); set({ ...idleVoice }); }),
    toggleMute: vi.fn(async () => {}),
    toggleDeafen: vi.fn(async () => {}),
  };
  return { v, log, set };
}

function manager(respond: (r: CallRoute, id: number) => CallInfo | null | Error = () => null) {
  const voice = fakeVoice();
  const sent: string[] = [];
  const notes: string[] = [];
  let now = T0 + 1000;
  const m = new CallManager({
    me: () => ME,
    voice: voice.v,
    now: () => now,
    notify: (t) => notes.push(t),
    request: async (route, id) => {
      sent.push(`${route} ${id}`);
      const r = respond(route, id);
      if (r instanceof Error) throw r;
      return { call: r };
    },
  });
  return { m, voice, sent, notes, tick: (ms: number) => { now += ms; } };
}

describe('call manager', () => {
  it('rings for a call that invites me, stops after answering and joins the voice room', async () => {
    const { m, voice, sent } = manager((r) => (r === 'callAnswer' ? call({ state: 'active', answered_at: new Date(T0 + 2000).toISOString() }) : null));
    expect(m.incoming()).toBeNull();
    m.onCallState(9, call(), null);
    expect(m.incoming()?.id).toBe('c1');
    await m.answer(9);
    expect(sent).toEqual(['callAnswer 9']);
    expect(voice.log).toEqual(['join 9']);
    expect(m.incoming()).toBeNull();
    // 상대가 끊으면 음성에서도 나온다
    m.onCallState(9, null, 'ended');
    expect(voice.log).toEqual(['join 9', 'leave']);
  });

  it('does not ring for my own call, declined calls, calls answered on another PC or old calls', async () => {
    const { m, tick } = manager();
    m.onCallState(1, call({ id: 'a', channel_id: 1, caller_id: ME, invited_ids: [BOB] }), null);
    m.onCallState(2, call({ id: 'b', channel_id: 2, declined_ids: [ME] }), null);
    m.onCallState(3, call({ id: 'c', channel_id: 3, state: 'active' }), null);
    expect(m.incoming()).toBeNull();
    m.onCallState(4, call({ id: 'd', channel_id: 4 }), null);
    expect(m.incoming()?.id).toBe('d');
    await m.decline(4);
    expect(m.incoming()).toBeNull();
    m.onCallState(5, call({ id: 'e', channel_id: 5, invited_ids: [ME, CAT], state: 'active' }), null);
    expect(m.incoming()?.id).toBe('e'); // 그룹 통화는 누가 받아도 나머지에게 계속 울린다
    tick(60_000);
    expect(m.incoming()).toBeNull();
  });

  it('places a call, waits in the room and tells me when the other side declines', async () => {
    const { m, voice, sent, notes } = manager((r) => (r === 'callStart' ? call({ caller_id: ME, invited_ids: [BOB] }) : null));
    await m.start(9);
    expect(sent).toEqual(['callStart 9']);
    expect(voice.log).toEqual(['join 9']);
    expect(m.get().outgoing).toBe(9);
    m.onCallState(9, null, 'declined');
    expect(voice.log).toEqual(['join 9', 'leave']);
    expect(m.get().outgoing).toBeNull();
    expect(notes).toEqual(['상대가 통화를 거절했습니다.']);
  });

  it('hangs up the call when I leave voice from anywhere', async () => {
    const { m, voice, sent } = manager((r) => (r === 'callStart' ? call({ caller_id: ME, invited_ids: [BOB] }) : null));
    await m.start(9);
    await voice.v.leave(); // 음성 막대의 나가기
    expect(sent).toEqual(['callStart 9', 'callEnd 9']);
    await m.hangup();
    expect(sent.filter((s) => s === 'callEnd 9').length).toBe(1); // 통화가 끝났으니 다시 보내지 않는다(아래 hangup은 음성만)
  });

  it('explains errors from old servers and the voice service', () => {
    expect(callErrorText({ kind: 'http', status: 404, message: '없는 경로입니다.', details: {} })).toBe('메신저 서버를 업데이트해야 통화를 쓸 수 있습니다.');
    expect(callErrorText({ kind: 'http', status: 503, message: 'x', details: { reason: 'voice_unavailable' } })).toContain('음성 기능');
    expect(callErrorText({ kind: 'http', status: 422, message: 'x', details: { reason: 'call_not_found' } })).toBe('통화가 이미 끝났습니다.');
  });
});

function input(over: Partial<ViewInput> = {}): ViewInput {
  return {
    calls: { calls: {}, dismissed: [], outgoing: null, busy: false },
    incoming: null,
    voice: idleVoice,
    screenFn: false,
    me: ME,
    names: { [ME]: '나민', [BOB]: '김밥', [CAT]: '최고' },
    channelName: (id) => (id === 9 ? '김밥' : '#회의'),
    voiceUsers: () => [BOB],
    prefs: DEFAULT_FLOAT,
    mainFocused: false,
    ...over,
  };
}

describe('call window view', () => {
  it('is hidden when there is nothing going on', () => {
    expect(callWindowView(input()).mode).toBe('none');
  });

  it('shows the incoming call with the caller name', () => {
    const v = callWindowView(input({ incoming: call() }));
    expect(v).toMatchObject({ mode: 'incoming', title: '김밥', status: '음성 통화가 왔습니다', channelId: 9 });
    const g = callWindowView(input({ incoming: call({ invited_ids: [ME, CAT] }) }));
    expect(g).toMatchObject({ title: '김밥', status: '김밥님이 그룹 통화를 겁니다', groupSize: 3 });
  });

  it('floats while in a voice room, puts me first and marks who is speaking', () => {
    const v = callWindowView(input({ voice: { ...idleVoice, channelId: 4, phase: 'connected', speaking: [BOB] } }));
    expect(v).toMatchObject({ mode: 'float', kind: 'room', title: '#회의', status: '음성 채널', since: null });
    expect(v.people.map((p) => [p.name, p.me, p.speaking])).toEqual([['나민', true, false], ['김밥', false, true]]);
    expect(v.screen.available).toBe(false);
    // (A)의 화면 공유가 있고 서버가 허락하면 버튼이 생긴다
    const s = callWindowView(input({ screenFn: true, voice: { ...idleVoice, channelId: 4, phase: 'connected', canScreenShare: true, screenSharing: true } as VoiceState }));
    expect(s.screen).toEqual({ available: true, on: true, quality: 'normal' });
  });

  it('shows the call state and timer for a DM call and hides when Folio is in front if asked', () => {
    const active = call({ state: 'active', answered_at: new Date(T0).toISOString() });
    const base = input({ calls: { calls: { 9: active }, dismissed: [], outgoing: null, busy: false }, voice: { ...idleVoice, channelId: 9, phase: 'connected' } });
    expect(callWindowView(base)).toMatchObject({ mode: 'float', kind: 'call', title: '김밥', status: '통화 중', since: T0 });
    expect(callWindowView({ ...base, mainFocused: true }).mode).toBe('float');
    expect(callWindowView({ ...base, mainFocused: true, prefs: { collapsed: false, hideWhenFocused: true } }).mode).toBe('none');
    const out = input({ calls: { calls: { 9: call({ caller_id: ME, invited_ids: [BOB] }) }, dismissed: [], outgoing: 9, busy: false }, voice: { ...idleVoice, channelId: 9, phase: 'connecting' } });
    expect(callWindowView(out).status).toBe('전화 거는 중…');
  });

  it('remembers float prefs and checks actions from the call window', () => {
    saveFloatPrefs({ collapsed: true, hideWhenFocused: true });
    expect(readFloatPrefs()).toEqual({ collapsed: true, hideWhenFocused: true });
    localStorage.setItem('folio.call.float', '{bad');
    expect(readFloatPrefs()).toEqual(DEFAULT_FLOAT);
    expect(isCallAction({ type: 'answer', channelId: 3 })).toBe(true);
    expect(isCallAction({ type: 'answer', channelId: 'x' })).toBe(false);
    expect(isCallAction({ type: 'mute' })).toBe(true);
    expect(isCallAction({ type: 'eval' })).toBe(false);
  });
});

describe('call window card', () => {
  it('answers or declines an incoming call', () => {
    const sent: CallAction[] = [];
    render(<CallCard view={callWindowView(input({ incoming: call() }))} send={(a) => sent.push(a)} />);
    expect(screen.getByRole('alertdialog', { name: '김밥 수신 통화' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '받기' }));
    fireEvent.click(screen.getByRole('button', { name: '거절' }));
    expect(sent).toEqual([{ type: 'answer', channelId: 9 }, { type: 'decline', channelId: 9 }]);
  });

  it('has mute, deafen, open, leave and collapse controls; screen share only when available', () => {
    const sent: CallAction[] = [];
    const view = callWindowView(input({ voice: { ...idleVoice, channelId: 4, phase: 'connected', muted: true } }));
    const { rerender } = render(<CallCard view={view} send={(a) => sent.push(a)} />);
    expect(screen.queryByRole('button', { name: '화면 공유' })).toBeNull();
    for (const n of ['마이크 켜기', '헤드셋 끄기', 'Folio 열기', '나가기', '접기']) fireEvent.click(screen.getByRole('button', { name: n }));
    expect(sent.map((a) => a.type)).toEqual(['mute', 'deafen', 'open', 'hangup', 'collapse']);
    fireEvent.click(screen.getByRole('button', { name: '빠른 설정' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Folio 창이 앞에 있으면 숨기기' }));
    expect(sent.at(-1)).toEqual({ type: 'hideWhenFocused' });
    rerender(<CallCard view={{ ...view, screen: { available: true, on: false, quality: 'normal' } }} send={(a) => sent.push(a)} />);
    fireEvent.click(screen.getByRole('button', { name: '화면 공유' }));
    expect(sent.at(-1)).toEqual({ type: 'hideWhenFocused' });
    expect(screen.getByRole('button', { name: /일반/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /움직임 부드럽게/ }));
    expect(sent.at(-1)).toEqual({ type: 'screen', quality: 'motion' });
    expect(screen.queryByRole('group', { name: '화면 공유 화질' })).toBeNull();
    rerender(<CallCard view={{ ...view, screen: { available: true, on: true, quality: 'motion' } }} send={(a) => sent.push(a)} />);
    fireEvent.click(screen.getByRole('button', { name: '화면 공유 멈추기' }));
    expect(sent.at(-1)).toEqual({ type: 'screen' });
    rerender(<CallCard view={{ ...view, collapsed: true }} send={(a) => sent.push(a)} />);
    expect(screen.getByRole('region', { name: '#회의 통화 막대(접힘)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '펼치기' }));
    expect(sent.at(-1)).toEqual({ type: 'collapse' });
  });

  it('formats the call timer', () => {
    expect(fmtElapsed(0)).toBe('0:00');
    expect(fmtElapsed(65_000)).toBe('1:05');
    expect(fmtElapsed(3_725_000)).toBe('1:02:05');
  });
});
