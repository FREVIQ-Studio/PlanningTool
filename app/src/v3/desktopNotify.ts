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
/** mention: @멘션 알림. 알림을 막는 동안 멘션만 통과시킬 때 Rust가 본다(notify/gate.ts) */
export interface ToastPlan { title: string; body: string; path: string; id?: number; mention?: boolean }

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
    id: r.id,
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
  await invoke('desktop_notify', { title: t.title, body: t.body, path: t.path, mention: t.mention ?? false });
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

// ── v0.3.4 이 PC의 Windows 알림 진단 ─────────────────────────
export interface NotificationStatus {
  setting: 'enabled' | 'disabled_app' | 'disabled_user' | 'disabled_policy' | 'disabled_manifest' | 'not_registered' | 'unknown';
  mode: 'unrestricted' | 'priority_only' | 'alarms_only' | 'unknown';
  app_id: string;
  supported: boolean;
}

export async function getNotificationStatus(): Promise<NotificationStatus> {
  if (!isTauri) return { setting: 'unknown', mode: 'unknown', app_id: '', supported: false };
  try { return await invoke<NotificationStatus>('notification_status'); }
  catch { return { setting: 'unknown', mode: 'unknown', app_id: '', supported: true }; }
}

export async function openNotificationSettings(): Promise<void> {
  if (!isTauri) return;
  await invoke('open_notification_settings').catch(() => {});
}

// 사람이 읽는 진단. blocked면 테스트 알림이 화면에 뜨지 않는다.
export function describeNotificationStatus(s: NotificationStatus): { lines: { text: string; ok: boolean }[]; blocked: boolean; fix: string } {
  if (!s.supported) return { lines: [{ text: '설치한 앱에서만 Windows 알림을 쓸 수 있습니다.', ok: false }], blocked: true, fix: '' };
  const lines: { text: string; ok: boolean }[] = [];
  let fix = '';
  switch (s.setting) {
    case 'enabled': lines.push({ text: 'Windows 설정에서 Folio 알림이 켜져 있습니다.', ok: true }); break;
    case 'disabled_app': fix = 'Windows 설정 → 시스템 → 알림에서 "Folio"를 켜세요.';
      lines.push({ text: `Windows 설정에서 Folio 알림이 꺼져 있습니다. ${fix}`, ok: false }); break;
    case 'disabled_user': fix = 'Windows 설정 → 시스템 → 알림에서 맨 위 "알림"을 켜세요.';
      lines.push({ text: `이 PC의 Windows 알림이 모두 꺼져 있습니다. ${fix}`, ok: false }); break;
    case 'disabled_policy': fix = '회사 정책(그룹 정책)이 알림을 막고 있습니다. PC 관리자에게 문의하세요.';
      lines.push({ text: fix, ok: false }); break;
    case 'disabled_manifest':
    case 'not_registered': fix = '시작 메뉴의 Folio 바로 가기로 실행하거나, 최신 설치 파일로 다시 설치하세요.';
      lines.push({ text: `Windows에 Folio 알림이 등록되지 않았습니다. ${fix}`, ok: false }); break;
    default: lines.push({ text: 'Windows 알림 설정을 확인하지 못했습니다. 테스트 알림으로 확인하세요.', ok: true });
  }
  if (s.mode === 'priority_only' || s.mode === 'alarms_only') {
    const dnd = '방해 금지 또는 집중 모드가 켜져 있어 알림이 화면에 뜨지 않고 알림 센터에만 쌓입니다. 작업 표시줄 오른쪽 시계를 눌러 끄거나, 우선순위 알림에 Folio를 추가하세요.';
    lines.push({ text: dnd, ok: false });
    if (!fix) fix = dnd;
  } else if (s.mode === 'unrestricted') {
    lines.push({ text: '방해 금지·집중 모드가 꺼져 있습니다.', ok: true });
  }
  const blocked = s.setting !== 'enabled' && s.setting !== 'unknown';
  return { lines, blocked, fix };
}
