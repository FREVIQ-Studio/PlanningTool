// 알림을 멈추는 때(이 PC·이 사용자). 소리·모양 설정(soundPrefs, stylePrefs)과 같은 방식으로 localStorage에 둔다.
import { useSyncExternalStore } from 'react';

export interface GatePrefs {
  /** 내가 화면을 공유하는 동안 알림 창과 소리를 멈춘다 */
  hideWhileSharing: boolean;
}

export const DEFAULT_GATE_PREFS: GatePrefs = { hideWhileSharing: true };

const key = (uid: string) => `folio.notify.gate.${uid}`;

export function normalizeGatePrefs(raw: unknown): GatePrefs {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return { hideWhileSharing: o.hideWhileSharing !== false };
}

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
let cache: { uid: string; raw: string | null; value: GatePrefs } | null = null;

export function readGatePrefs(uid: string | null | undefined): GatePrefs {
  if (!uid) return DEFAULT_GATE_PREFS;
  let raw: string | null = null;
  try { raw = localStorage.getItem(key(uid)); } catch { /* 기본값 */ }
  // useSyncExternalStore는 같은 값이면 같은 객체를 받아야 한다
  if (cache && cache.uid === uid && cache.raw === raw) return cache.value;
  let parsed: unknown = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
  cache = { uid, raw, value: normalizeGatePrefs(parsed) };
  return cache.value;
}

export function saveGatePrefs(uid: string, patch: Partial<GatePrefs>): void {
  try { localStorage.setItem(key(uid), JSON.stringify(normalizeGatePrefs({ ...readGatePrefs(uid), ...patch }))); } catch { /* 이번 실행만 */ }
  for (const l of listeners) l();
}

export function useGatePrefs(uid: string | null | undefined): GatePrefs {
  return useSyncExternalStore(subscribe, () => readGatePrefs(uid));
}
