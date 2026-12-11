// 알림 소리 설정(이 PC·이 사용자, 0.6.3). 소리는 Rust가 알림 창을 띄울 때 낸다(창이 트레이에 숨어 있어도).
// 화면은 설정을 localStorage에 두고, 시작할 때와 바꿀 때 Rust에 보낸다(notify_set_sound).
// 소리 파일은 scripts/gen-notify-sounds.mjs가 합성한 것이다(src-tauri/sounds).
import { useEffect, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../lib/native';

export const SOUND_OPTIONS = [
  { id: 'chime', label: '맑은 차임' },
  { id: 'pop', label: '톡' },
  { id: 'ping', label: '핑' },
  { id: 'bell', label: '작은 종' },
  { id: 'marimba', label: '마림바' },
  { id: 'knock', label: '두드림' },
  { id: 'none', label: '소리 없음' },
] as const;
export type SoundId = (typeof SOUND_OPTIONS)[number]['id'];

export interface SoundPrefs {
  /** 채널 메시지·스레드 답글·Folio 알림 */
  regular: SoundId;
  /** 멘션·DM */
  important: SoundId;
  /** 0~100 */
  volume: number;
}

export const DEFAULT_SOUND: SoundPrefs = { regular: 'pop', important: 'chime', volume: 70 };

const key = (uid: string) => `folio.notify.sound.${uid}`;
const isSound = (v: unknown): v is SoundId => SOUND_OPTIONS.some((o) => o.id === v);

export function normalizeSound(raw: unknown): SoundPrefs {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const vol = typeof o.volume === 'number' && Number.isFinite(o.volume) ? Math.round(Math.min(100, Math.max(0, o.volume))) : DEFAULT_SOUND.volume;
  return {
    regular: isSound(o.regular) ? o.regular : DEFAULT_SOUND.regular,
    important: isSound(o.important) ? o.important : DEFAULT_SOUND.important,
    volume: vol,
  };
}

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
let cache: { raw: string | null; uid: string; value: SoundPrefs } | null = null;

export function readSound(uid: string | null | undefined): SoundPrefs {
  if (!uid) return DEFAULT_SOUND;
  let raw: string | null = null;
  try { raw = localStorage.getItem(key(uid)); } catch { /* 기본값 */ }
  // useSyncExternalStore는 같은 값이면 같은 객체를 받아야 한다
  if (cache && cache.uid === uid && cache.raw === raw) return cache.value;
  let parsed: unknown = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
  cache = { raw, uid, value: normalizeSound(parsed) };
  return cache.value;
}

export function saveSound(uid: string, next: SoundPrefs): void {
  try { localStorage.setItem(key(uid), JSON.stringify(normalizeSound(next))); } catch { /* 이번 실행만 */ }
  for (const l of listeners) l();
}

export function useSoundPrefs(uid: string | null | undefined): SoundPrefs {
  return useSyncExternalStore(subscribe, () => readSound(uid));
}

export async function pushSound(p: SoundPrefs): Promise<void> {
  if (!isTauri) return;
  await invoke('notify_set_sound', { prefs: p });
}

export async function previewSound(id: SoundId, volume: number): Promise<void> {
  if (!isTauri || id === 'none') return;
  await invoke('notify_preview_sound', { id, volume: Math.round(volume) });
}

/** 레이아웃에 하나: 지금 사용자의 소리 설정을 Rust에 알려 둔다 */
export function useSoundPrefsSync(uid: string | null | undefined): void {
  const p = useSoundPrefs(uid);
  useEffect(() => { if (uid) void pushSound(p).catch(() => {}); }, [uid, p]);
}
