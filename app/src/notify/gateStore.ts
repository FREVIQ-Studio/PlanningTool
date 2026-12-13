// 지금 알림을 막는 중인지(gate.ts의 결과)를 앱에 하나 두고 Rust에 알린다.
// 공유 상태는 음성 클라이언트에서 읽기만 한다. 공유가 어떤 식으로 끝나든(중지·나가기·끊김) 상태가 풀리면 알림도 돌아온다.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../lib/native';
import { useChatController } from '../chat/ChatProvider';
import { dndOf } from '../chat/presence';
import { emptyData } from '../chat/store';
import { voiceClient, type VoiceState } from '../chat/voice';
import { OPEN_GATE, decideGate, sameGate, type Gate } from './gate';
import { useGatePrefs } from './gatePrefs';
import { inQuiet } from './quiet';

let current: Gate = OPEN_GATE;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const currentGate = (): Gate => current;
export const useGate = (): Gate => useSyncExternalStore(subscribe, currentGate);

export function setGate(next: Gate): void {
  if (sameGate(current, next)) return;
  current = next;
  for (const l of listeners) l();
  void pushGate(next).catch(() => {});
}

async function pushGate(g: Gate): Promise<void> {
  if (!isTauri) return;
  await invoke('notify_set_gate', { gate: { popup: g.popup, mention: g.mention, ring: g.ring, clear: g.clear } });
}

/** 내 화면이 나가는 중인가. 시작·중지 사이에는 두 값이 잠깐 다르므로 하나라도 있으면 공유 중으로 본다 */
export const isSharing = (v: VoiceState): boolean => v.screenSharing || v.screens.some((s) => s.local);

const noop = () => () => {};
function useSharing(): boolean {
  const ctl = useChatController();
  const voice = useMemo(() => (ctl ? voiceClient(ctl) : null), [ctl]);
  return useSyncExternalStore(voice?.subscribe ?? noop, useCallback(() => !!voice && isSharing(voice.get()), [voice]));
}

const NO_CHAT = emptyData();
const noChat = () => NO_CHAT;
const MAX_TIMER = 2 ** 31 - 1;
/** 내가 방해 금지 중인가와 끝나는 시각(ms, 끌 때까지면 null). 메신저가 꺼져 있거나 로그아웃하면 아니다 */
export function useDnd(): { on: boolean; until: number | null } {
  const ctl = useChatController();
  const data = useSyncExternalStore(ctl?.store.subscribe ?? noop, ctl?.store.get ?? noChat, noChat);
  const [, tick] = useState(0);
  const { on, until } = dndOf(data);
  useEffect(() => {
    if (!on || until === null) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.min(Math.max(until - Date.now(), 0) + 50, MAX_TIMER));
    return () => clearTimeout(t);
  }, [on, until]);
  return useMemo(() => ({ on, until }), [on, until]);
}

/** 분이 바뀔 때마다 다시 그린다. 절전에서 깨어난 뒤에도 15초 안에 맞춘다 */
function useMinute(): number {
  const read = () => Math.floor(Date.now() / 60_000);
  const [m, setM] = useState(read);
  useEffect(() => {
    const t = setInterval(() => setM(read()), 15_000);
    return () => clearInterval(t);
  }, []);
  return m;
}

/** 레이아웃에 하나(DesktopNotifier): 막을지 정해 앱과 Rust에 알린다 */
export function useNotifyGateSync(uid: string | null | undefined): void {
  const prefs = useGatePrefs(uid);
  const sharing = useSharing();
  const dnd = useDnd().on;
  const minute = useMinute();
  const gate = useMemo(() => (uid ? decideGate({
    sharing: sharing && prefs.hideWhileSharing,
    dnd,
    quiet: prefs.quiet.enabled && inQuiet(prefs.quiet.rules, new Date()) ? prefs.quiet : null,
  }) : OPEN_GATE),
  // minute: 시간이 지나 바뀌는 값(조용한 시간)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [uid, sharing, dnd, prefs, minute]);
  useEffect(() => { setGate(gate); }, [gate]);
  useEffect(() => {
    // 화면을 다시 불러왔을 때 Rust에 남은 옛 값을 덮는다
    void pushGate(currentGate()).catch(() => {});
    return () => setGate(OPEN_GATE);
  }, []);
}
