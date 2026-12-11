// 알림 창 모양(이 PC·이 사용자, 0.6.3): 글래스 · 소프트 모던 · 미니멀 슬릭.
// 화면은 localStorage에 두고, 시작할 때와 바꿀 때 Rust에 보낸다(notify_set_style). 알림 창은 Rust에서 받아 쓴다.
import { useEffect, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../lib/native';
import { DEFAULT_STYLE, isPopupStyle, type PopupStyle } from './popupModel';

const key = (uid: string) => `folio.notify.style.${uid}`;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function readStyle(uid: string | null | undefined): PopupStyle {
  if (!uid) return DEFAULT_STYLE;
  let raw: string | null = null;
  try { raw = localStorage.getItem(key(uid)); } catch { /* 기본값 */ }
  return isPopupStyle(raw) ? raw : DEFAULT_STYLE;
}

export function saveStyle(uid: string, style: PopupStyle): void {
  try { localStorage.setItem(key(uid), isPopupStyle(style) ? style : DEFAULT_STYLE); } catch { /* 이번 실행만 */ }
  for (const l of listeners) l();
}

export function usePopupStyle(uid: string | null | undefined): PopupStyle {
  return useSyncExternalStore(subscribe, () => readStyle(uid));
}

/** me: 내 표시 이름(알림 창이 멘션 알림에서 이 이름을 @칩으로 보인다) */
export async function pushStyle(style: PopupStyle, me: string | null = null): Promise<void> {
  if (!isTauri) return;
  await invoke('notify_set_style', { style, me });
}

/** 멘션·DM·스레드 답글 미리 보기 세 장을 띄운다 */
export async function previewPopup(me: string | null | undefined): Promise<void> {
  if (!isTauri) return;
  await invoke('popup_preview', { me: me ?? null });
}

/** 레이아웃에 하나: 지금 사용자의 알림 모양을 Rust에 알려 둔다 */
export function usePopupStyleSync(uid: string | null | undefined, me: string | null = null): void {
  const s = usePopupStyle(uid);
  useEffect(() => { if (uid) void pushStyle(s, me).catch(() => {}); }, [uid, s, me]);
}
