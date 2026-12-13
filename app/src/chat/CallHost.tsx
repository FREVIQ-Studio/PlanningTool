// 본 창 쪽 통화 관리 (0.7.1). ChatProvider 안에 하나 둔다.
// - 서버 call.state를 CallManager에 넘기고, 통화 창(call.html)에 보일 내용을 보내고, 통화 창 버튼을 받아 처리한다.
// - 전화가 오면 벨(Rust call_ring)과 수신 창, 음성 채널·통화 중이면 항상 위 플로팅 막대를 띄운다.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { useAsk, useToast } from '../components/ui';
import type { CallEndReason, CallInfo } from './protocol';
import type { ChatController } from './controller';
import { channelTitle } from './store';
import { startCall, useDndGate } from './dnd';
import { chat, onFrame } from './transport';
import { useVoice, voiceClient } from './voice';
import {
  CALL_ACTION_EVENT, CALL_FRAME_EVENT, CALL_STATE_EVENT, CallManager, callWindowView, isCallAction, readFloatPrefs, saveFloatPrefs,
  type CallAudio, type CallFrame, type CallWindowView, type FloatPrefs, type VoiceLike,
} from './calls';
import { getUserVolume, getUserVolumes, setUserVolume, setVoicePrefs, subscribeVoicePrefs, useVoicePrefs } from '../voice/prefs';
import { useAudioDevices } from '../voice/devices';
import { openScreenPopout, ScreenFrames } from '../call/frames';

/** 걸 때 상대가 방해 금지 중이면 묻는 창(CallHost가 붙인다) */
let askDnd: ReturnType<typeof useAsk> = async () => null;

let shared: { ctl: ChatController; m: CallManager } | null = null;

/** 앱 하나에 하나(DM 머리의 통화 버튼도 이것을 쓴다) */
export function callManager(ctl: ChatController): CallManager {
  if (shared?.ctl === ctl) return shared.m;
  shared?.m.dispose();
  const nameOf = (id: string) => ctl.store.get().users[id]?.display_name ?? '상대';
  const m: CallManager = new CallManager({
    me: () => ctl.store.get().me?.id,
    request: (route, channelId) => route === 'callStart' ? startCall(channelId, async (o) => !!await askDnd(o), (t) => m.note(t), nameOf) : chat.request(route, { params: { channel_id: channelId } }),
    voice: voiceClient(ctl) as unknown as VoiceLike,
  });
  shared = { ctl, m };
  return m;
}

export function useCalls(m: CallManager) {
  return useSyncExternalStore(m.subscribe, m.get, m.get);
}

function useMainFocused(): boolean {
  const read = () => !document.hidden && document.hasFocus();
  const [f, setF] = useState(read);
  useEffect(() => {
    const on = () => setF(read());
    window.addEventListener('focus', on);
    window.addEventListener('blur', on);
    document.addEventListener('visibilitychange', on);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', on);
      document.removeEventListener('visibilitychange', on);
    };
  }, []);
  return f;
}

export function CallHost({ ctl }: { ctl: ChatController }) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const m = useMemo(() => callManager(ctl), [ctl]);
  askDnd = useAsk();
  const dnd = useDndGate(ctl);
  const voice = voiceClient(ctl);
  const v = useVoice(voice);
  const calls = useCalls(m);
  const data = useSyncExternalStore(ctl.store.subscribe, ctl.store.get, ctl.store.get);
  const focused = useMainFocused();
  const [prefs, setPrefs] = useState<FloatPrefs>(readFloatPrefs);
  const [tick, setTick] = useState(0);
  // 0.7.2: 빠른 설정(음량·장치), 사람별 음량, 연결 지연, 통화 창에서 크게 보는 화면
  const vp = useVoicePrefs();
  const userVols = useSyncExternalStore(subscribeVoicePrefs, getUserVolumes, getUserVolumes);
  const [devices] = useAudioDevices();
  const [latency, setLatency] = useState<number | null>(null);
  const [bigScreen, setBigScreen] = useState<string | null>(null);
  const connected = v.phase === 'connected';
  useEffect(() => {
    if (!connected) { setLatency(null); return; }
    let gone = false;
    const read = () => { void voice.latency().then((ms) => { if (!gone) setLatency(ms); }).catch(() => {}); };
    read();
    const t = setInterval(read, 5000);
    return () => { gone = true; clearInterval(t); };
  }, [connected, voice]);
  const audio: CallAudio = useMemo(() => ({
    inputVolume: vp.inputVolume, outputVolume: vp.outputVolume, inputDeviceId: vp.inputDeviceId, outputDeviceId: vp.outputDeviceId,
    inputs: devices.inputs, outputs: devices.outputs,
  }), [vp, devices]);

  // 알림은 본 창 토스트로
  useEffect(() => m.setNotify((t, tone) => toastRef.current(t, tone === 'err' ? 'err' : 'ok')), [m]);

  // 서버 신호
  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    void onFrame((f) => {
      if (f.kind !== 'ephemeral') return;
      const e = f.data as { t?: string; ch?: number; d?: { channel_id: number; call: CallInfo | null; reason: CallEndReason | null } };
      if (e.t === 'call.state' && e.d) m.onCallState(e.d.channel_id, e.d.call, e.d.reason);
    }).then((u) => { if (gone) u(); else off = u; });
    return () => { gone = true; off?.(); };
  }, [m]);

  // 벨이 울리는 동안 몇 초마다 다시 본다(시간이 지나면 수신 창을 닫는다)
  const ringing = Object.keys(calls.calls).length > 0;
  useEffect(() => {
    if (!ringing) return;
    const t = setInterval(() => setTick((n) => n + 1), 3000);
    return () => clearInterval(t);
  }, [ringing]);

  const incoming = dnd ? null : m.incoming();
  const screenFn = typeof (voice as unknown as { startScreenShare?: unknown }).startScreenShare === 'function';
  const view: CallWindowView = useMemo(() => callWindowView({
    calls, incoming, voice: v, screenFn, me: data.me?.id, prefs, mainFocused: focused,
    names: Object.fromEntries(Object.values(data.users).map((u) => [u.id, u.display_name])),
    channelName: (id) => {
      const c = data.channels[id];
      return c ? channelTitle(c, data.users, data.me?.id) : '음성 통화';
    },
    voiceUsers: (id) => data.channels[id]?.voice_user_ids ?? [],
    audio, latencyMs: latency, userVolume: (u) => userVols[u] ?? getUserVolume(u),
  // tick: 시간이 지나 바뀌는 값(수신 만료)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [calls, incoming?.id, v, screenFn, data.me?.id, data.users, data.channels, prefs, focused, tick, audio, latency, userVols]);

  // 통화 창으로 보낸다
  const lastMode = useRef<CallWindowView['mode']>('none');
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    void emitTo('call', CALL_STATE_EVENT, view).catch(() => {});
    if (view.mode !== lastMode.current) {
      lastMode.current = view.mode;
      void invoke('call_window_show', { visible: view.mode !== 'none' }).catch(() => {});
    }
  }, [view]);

  // 화면 공유 미리보기: 통화 창이 펼쳐져 보일 때만 그림을 보낸다
  const frames = useMemo(() => new ScreenFrames((id, url, big) => {
    void emitTo('call', CALL_FRAME_EVENT, { id, url, big } satisfies CallFrame).catch(() => {});
  }), []);
  const showing = view.mode === 'float' && !view.collapsed;
  useEffect(() => {
    const big = bigScreen && v.screens.some((x) => x.id === bigScreen) ? bigScreen : null;
    frames.update(v.screens, big, showing);
  }, [frames, v.screens, bigScreen, showing]);
  useEffect(() => () => frames.dispose(), [frames]);
  // 팝아웃 창: 공유가 끝나면 닫는다
  const popouts = useRef(new Map<string, { closed(): boolean; close(): void }>());
  useEffect(() => {
    for (const [id, w] of popouts.current) {
      if (w.closed() || !v.screens.some((x) => x.id === id)) { if (!w.closed()) w.close(); popouts.current.delete(id); }
    }
  }, [v.screens]);
  const screensRef = useRef(v.screens);
  screensRef.current = v.screens;

  // 벨
  const ringId = incoming?.id ?? null;
  useEffect(() => {
    void invoke('call_ring', { on: !!ringId }).catch(() => {});
  }, [ringId]);
  useEffect(() => () => {
    void invoke('call_ring', { on: false }).catch(() => {});
    void invoke('call_window_show', { visible: false }).catch(() => {});
  }, []);

  // 통화 창의 버튼
  useEffect(() => {
    const update = (p: FloatPrefs) => { saveFloatPrefs(p); setPrefs(p); };
    let off: (() => void) | null = null;
    let gone = false;
    void listen<unknown>(CALL_ACTION_EVENT, (e) => {
      const a = e.payload;
      if (!isCallAction(a)) return;
      const anyVoice = voice as unknown as { toggleScreenShare?: () => Promise<void> };
      switch (a.type) {
        case 'hello': void emitTo('call', CALL_STATE_EVENT, viewRef.current).catch(() => {}); break;
        case 'answer': void m.answer(a.channelId); break;
        case 'decline': void m.decline(a.channelId); break;
        case 'hangup': void m.hangup(); break;
        case 'mute': void voice.toggleMute(); break;
        case 'deafen': void voice.toggleDeafen(); break;
        case 'screen': void anyVoice.toggleScreenShare?.().catch((err: unknown) => toastRef.current(String(err), 'err')); break;
        case 'open': void invoke('call_open_main', { path: viewRef.current.openPath }).catch(() => {}); break;
        case 'collapse': { const p = readFloatPrefs(); update({ ...p, collapsed: !p.collapsed }); break; }
        case 'hideWhenFocused': { const p = readFloatPrefs(); update({ ...p, hideWhenFocused: !p.hideWhenFocused }); break; }
        case 'settings': void invoke('call_open_main', { path: '/settings?c=voice' }).catch(() => {}); break;
        case 'audio': setVoicePrefs(a.patch); break;
        case 'userVolume': setUserVolume(a.userId, { ...(a.volume !== undefined ? { volume: a.volume } : {}), ...(a.muted !== undefined ? { muted: a.muted } : {}) }); break;
        case 'watch': setBigScreen(a.id); break;
        case 'popout': {
          const share = screensRef.current.find((x) => x.id === a.id);
          if (!share) break;
          const name = viewRef.current.screens.find((x) => x.id === a.id)?.name ?? '화면 공유';
          const w = popouts.current.get(a.id);
          if (w && !w.closed()) break;
          const opened = openScreenPopout(share, `${name}의 화면`);
          if (opened) popouts.current.set(a.id, opened);
          else {
            // 새 창을 열지 못하면 본 창의 그 채널에서 본다
            void invoke('call_open_main', { path: viewRef.current.openPath }).catch(() => {});
            toastRef.current('팝아웃 창을 열지 못해 Folio에서 화면을 엽니다.', 'err');
          }
          break;
        }
      }
    }).then((u) => { if (gone) u(); else off = u; });
    return () => { gone = true; off?.(); };
  }, [m, voice]);

  return null;
}
