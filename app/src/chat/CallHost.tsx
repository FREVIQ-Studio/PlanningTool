// 본 창 쪽 통화 관리 (0.7.1). ChatProvider 안에 하나 둔다.
// - 서버 call.state를 CallManager에 넘기고, 통화 창(call.html)에 보일 내용을 보내고, 통화 창 버튼을 받아 처리한다.
// - 전화가 오면 벨(Rust call_ring)과 수신 창, 음성 채널·통화 중이면 항상 위 플로팅 막대를 띄운다.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { useToast } from '../components/ui';
import type { CallEndReason, CallInfo } from './protocol';
import type { ChatController } from './controller';
import { channelTitle } from './store';
import { chat, onFrame } from './transport';
import { useVoice, voiceClient } from './voice';
import {
  CALL_ACTION_EVENT, CALL_STATE_EVENT, CallManager, callWindowView, isCallAction, readFloatPrefs, saveFloatPrefs,
  type CallWindowView, type FloatPrefs, type VoiceLike,
} from './calls';

let shared: { ctl: ChatController; m: CallManager } | null = null;

/** 앱 하나에 하나(DM 머리의 통화 버튼도 이것을 쓴다) */
export function callManager(ctl: ChatController): CallManager {
  if (shared?.ctl === ctl) return shared.m;
  shared?.m.dispose();
  const m = new CallManager({
    me: () => ctl.store.get().me?.id,
    request: (route, channelId) => chat.request(route, { params: { channel_id: channelId } }),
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
  const voice = voiceClient(ctl);
  const v = useVoice(voice);
  const calls = useCalls(m);
  const data = useSyncExternalStore(ctl.store.subscribe, ctl.store.get, ctl.store.get);
  const focused = useMainFocused();
  const [prefs, setPrefs] = useState<FloatPrefs>(readFloatPrefs);
  const [tick, setTick] = useState(0);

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

  const incoming = m.incoming();
  const screenFn = typeof (voice as unknown as { startScreenShare?: unknown }).startScreenShare === 'function';
  const view: CallWindowView = useMemo(() => callWindowView({
    calls, incoming, voice: v, screenFn, me: data.me?.id, prefs, mainFocused: focused,
    names: Object.fromEntries(Object.values(data.users).map((u) => [u.id, u.display_name])),
    channelName: (id) => {
      const c = data.channels[id];
      return c ? channelTitle(c, data.users, data.me?.id) : '음성 통화';
    },
    voiceUsers: (id) => data.channels[id]?.voice_user_ids ?? [],
  // tick: 시간이 지나 바뀌는 값(수신 만료)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [calls, incoming?.id, v, screenFn, data.me?.id, data.users, data.channels, prefs, focused, tick]);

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
      }
    }).then((u) => { if (gone) u(); else off = u; });
    return () => { gone = true; off?.(); };
  }, [m, voice]);

  return null;
}
