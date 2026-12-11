// 메신저 알림 전체 켜기·끄기(이 PC, 사용자별)와 채널 음소거 기한(이 PC) (0.6.2).
// - 전체 끄기: 알림 창(0.6.3, 이전에는 Windows 토스트)과 소리, 시작 요약, 작업 표시줄·트레이 배지의 메신저 몫을 모두 끈다. 서버 설정은 건드리지 않는다.
// - 음소거 기한: 서버는 음소거를 켜고 끄기만 안다. "1시간 동안" 같은 기한은 이 PC가 기억했다가 지나면 서버에 음소거 해제를 보낸다.
//   앱이 꺼져 있으면 다음에 켤 때 푼다.
import { useSyncExternalStore } from 'react';
import type { ChannelView } from './protocol';

/** 0.6.1까지 쓰던 PC 전체 값. 사용자별 값이 없으면 이것을 따른다 */
export const TOASTS_KEY = 'folio.chat.toasts';
const notifyKey = (uid: string) => `${TOASTS_KEY}.${uid}`;
const muteKey = (uid: string) => `folio.chat.mute-until.${uid}`;

const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function readChatNotify(uid: string | null | undefined): boolean {
  try {
    const own = uid ? localStorage.getItem(notifyKey(uid)) : null;
    if (own !== null) return own !== '0';
    return localStorage.getItem(TOASTS_KEY) !== '0';
  } catch { return true; }
}

export function setChatNotify(uid: string, on: boolean): void {
  try { localStorage.setItem(notifyKey(uid), on ? '1' : '0'); } catch { /* 이번 실행만 */ }
  emit();
}

/** 화면이 함께 바뀌도록 구독한다(설정 화면과 메신저 화면의 단추) */
export function useChatNotify(uid: string | null | undefined): boolean {
  return useSyncExternalStore(subscribe, () => readChatNotify(uid));
}

export function readMuteUntil(uid: string): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(muteKey(uid)) ?? '{}') as unknown;
    if (!v || typeof v !== 'object') return {};
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, t]) => typeof t === 'number' && Number.isFinite(t))) as Record<string, number>;
  } catch { return {}; }
}

/** until이 null이면 기한을 지운다(계속 음소거이거나 음소거를 푼 경우) */
export function setMuteUntil(uid: string, channelId: number, until: number | null): void {
  const all = readMuteUntil(uid);
  if (until === null) delete all[channelId]; else all[channelId] = until;
  try { localStorage.setItem(muteKey(uid), JSON.stringify(all)); } catch { /* 이번 실행만 */ }
  emit();
}

export function useMuteUntil(uid: string | null | undefined, channelId: number): number | null {
  return useSyncExternalStore(subscribe, () => (uid ? readMuteUntil(uid)[channelId] ?? null : null));
}

/** 기한이 지나 풀어야 할 채널. 이미 음소거가 풀린 채널의 기한은 지운다 */
export function dueUnmutes(uid: string, now: number, channels: Record<number, ChannelView>): number[] {
  const out: number[] = [];
  for (const [k, until] of Object.entries(readMuteUntil(uid))) {
    const id = Number(k);
    const c = channels[id];
    if (!c) continue;
    if (!c.me?.muted) { setMuteUntil(uid, id, null); continue; }
    if (until <= now) out.push(id);
  }
  return out;
}
