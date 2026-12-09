// v0.3.1 Windows 알림(토스트).
// 앱 안 알림함과 같은 알림을 Windows 토스트로도 띄운다. 새 알림 확인은 기존 경량 폴링(get_sync_state, 60초)에 얹고,
// 읽지 않은 알림이 있고 마지막으로 본 변경 뒤에 바뀐 것이 있을 때만 get_notifications_v2를 한 번 부른다.
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../lib/native';
import type { NotificationRow } from '../lib/types';

export type NotifKind = 'mention' | 'assign' | 'comment' | 'publish' | 'schedule' | 'issue';

export const NOTIF_KINDS: { kind: NotifKind; label: string; hint: string }[] = [
  { kind: 'mention', label: '멘션', hint: '댓글에서 나를 @멘션' },
  { kind: 'assign', label: '담당 지정', hint: '기획서·이슈 담당자로 지정' },
  { kind: 'comment', label: '댓글', hint: '내 기획서·항목·이슈의 댓글과 답글' },
  { kind: 'publish', label: '확정·변경', hint: '기획서 확정, 재고정, 열람 확인 요청, AI 초안' },
  { kind: 'schedule', label: '일정', hint: '기획서·이슈 마감일 변경' },
  { kind: 'issue', label: '이슈 변경', hint: '상태·내용·빌드 변경' },
];
const KIND_LABEL = Object.fromEntries(NOTIF_KINDS.map((k) => [k.kind, k.label])) as Record<NotifKind, string>;

export interface DesktopPrefs { enabled: boolean; kinds: Record<NotifKind, boolean> }
export type DesktopRow = NotificationRow & { path: string; kind?: NotifKind };
export interface ToastPlan { title: string; body: string; path: string }

// 저장 값이 비었거나 일부만 있어도 기본값(모두 켬)으로 채운다
export function normalizePrefs(raw: unknown): DesktopPrefs {
  const o = raw && typeof raw === 'object' ? raw as { enabled?: unknown; kinds?: Record<string, unknown> } : {};
  const kinds = {} as Record<NotifKind, boolean>;
  for (const { kind } of NOTIF_KINDS) kinds[kind] = o.kinds?.[kind] !== false;
  return { enabled: o.enabled !== false, kinds };
}

export const SUMMARY_LIMIT = 3; // 한 번에 이보다 많으면 요약 1건
export const FETCH_LIMIT = 50;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// 새로 띄울 토스트를 정한다. lastId 이하(이미 처리한 알림)·읽은 알림·끈 종류는 건너뛴다.
// startup이면 여러 건을 요약 1건으로, 실행 중이면 SUMMARY_LIMIT건을 넘을 때 요약한다.
export function planToasts(rows: DesktopRow[], o: { lastId: number; prefs: DesktopPrefs; startup: boolean }): { toasts: ToastPlan[]; lastId: number } {
  const lastId = rows.reduce((m, r) => Math.max(m, r.id), o.lastId);
  if (!o.prefs.enabled) return { toasts: [], lastId };
  const fresh = rows
    .filter((r) => r.id > o.lastId && !r.seen && o.prefs.kinds[r.kind ?? 'publish'] !== false)
    .sort((a, b) => a.id - b.id);
  if (!fresh.length) return { toasts: [], lastId };
  if ((o.startup && fresh.length > 1) || fresh.length > SUMMARY_LIMIT) {
    const latest = fresh[fresh.length - 1];
    const more = rows.length >= FETCH_LIMIT ? ' 이상' : '';
    return { lastId, toasts: [{
      title: `읽지 않은 알림 ${fresh.length}건${more}`,
      body: clip(`${latest.summary}${fresh.length > 1 ? ` 외 ${fresh.length - 1}건` : ''}`, 200),
      path: '/notifications',
    }] };
  }
  return { lastId, toasts: fresh.map((r) => ({
    title: clip(`${KIND_LABEL[r.kind ?? 'publish'] ?? '알림'}${r.actor_name ? ` · ${r.actor_name}` : ''}`, 100),
    body: clip(r.summary, 200),
    path: r.path,
  })) };
}

// 같은 알림을 두 번 띄우지 않도록 마지막으로 처리한 알림 id를 사용자별로 기억한다(이 PC)
const lastKey = (uid: string) => `pt-desktop-toast:${uid}`;
export function readLastToastId(uid: string): number | null {
  try { const v = localStorage.getItem(lastKey(uid)); return v === null ? null : Number(v) || 0; } catch { return null; }
}
export function writeLastToastId(uid: string, id: number) {
  try { localStorage.setItem(lastKey(uid), String(id)); } catch { /* 저장 못 하면 이번 실행 동안만 기억 */ }
}

export async function showDesktopToast(t: ToastPlan): Promise<void> {
  if (!isTauri) return;
  await invoke('desktop_notify', { title: t.title, body: t.body, path: t.path });
}

// Windows 시작 시 자동 실행(이 PC 설정). 웹 실행에서는 null.
export async function getAutostart(): Promise<boolean | null> {
  if (!isTauri) return null;
  try { return await invoke<boolean>('autostart_get'); } catch { return null; }
}
export async function setAutostart(enabled: boolean): Promise<void> {
  if (!isTauri) return;
  await invoke('autostart_set', { enabled });
}

// 토스트를 누르면 Rust가 창을 앞으로 가져오고 이 이벤트로 이동할 경로를 보낸다
export const OPEN_EVENT = 'desktop-notification-open';
export async function listenToastOpen(onPath: (path: string) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<string>(OPEN_EVENT, (e) => { if (typeof e.payload === 'string' && e.payload.startsWith('/')) onPath(e.payload); });
}
