// 하루 한 번 "오늘 마감·지남·검토 대기" 요약 알림.
// - 정한 요일·시각이 지나면 한 번 띄운다. 그때 앱이 꺼져 있었으면 다음에 켰을 때 한 번 띄우고, 그날은 다시 띄우지 않는다.
// - 알림을 막는 중(화면 공유·조용한 시간)이면 풀린 뒤에 띄운다. 챙길 일이 없으면 띄우지 않는다.
import { useEffect } from 'react';
import { fetchMyWork, type MyWorkRow } from '../lib/queries/v3';
import { isTauri } from '../lib/native';
import { groupByDue, todayIso } from '../v3/MyTasks';
import { showDesktopToast, type ToastPlan } from '../v3/desktopNotify';
import { currentGate } from './gateStore';
import { gateAllows } from './gate';
import { readGatePrefs, type DigestPrefs } from './gatePrefs';
import { minutesOf } from './quiet';
import { filterActiveDueAlarms, readDismissedDueAlarms, type DismissedDueMap } from './dueAlarm';

export interface DigestState {
  /** 여기까지의 요약 시각은 처리했다(ms) */
  at: number;
  /** 마지막으로 처리한 날(YYYY-MM-DD). 하루에 두 번 띄우지 않는다 */
  shown: string | null;
}

const key = (uid: string) => `folio.notify.digest-at.${uid}`;

export function readDigestState(uid: string): DigestState | null {
  try {
    const v = JSON.parse(localStorage.getItem(key(uid)) ?? 'null') as Partial<DigestState> | null;
    return v && typeof v.at === 'number' && Number.isFinite(v.at) ? { at: v.at, shown: typeof v.shown === 'string' ? v.shown : null } : null;
  } catch { return null; }
}
export function writeDigestState(uid: string, s: DigestState): void {
  try { localStorage.setItem(key(uid), JSON.stringify(s)); } catch { /* 이번 실행만 */ }
}
/** 설정을 바꾼 뒤에는 지금부터의 시각만 센다(이미 지난 시각으로 바꿔도 바로 뜨지 않는다) */
export function restartDigest(uid: string, now = new Date()): void {
  writeDigestState(uid, { at: now.getTime(), shown: readDigestState(uid)?.shown ?? null });
}

/** now까지 가장 최근의 요약 시각 */
export function lastSlot(p: Pick<DigestPrefs, 'days' | 'time'>, now: Date): number | null {
  const m = minutesOf(p.time);
  for (let back = 0; back <= 7; back++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, Math.floor(m / 60), m % 60);
    if (d.getTime() <= now.getTime() && p.days.includes(d.getDay())) return d.getTime();
  }
  return null;
}

export function digestDue(p: DigestPrefs, s: DigestState, now: Date): boolean {
  if (!p.enabled || s.shown === todayIso(now)) return false;
  const slot = lastSlot(p, now);
  return slot !== null && slot > s.at;
}

/** 내 할 일 화면과 같은 기준으로 센다(종료일 +3일 경과·사용자 삭제 제외). 셋 다 없으면 null */
export function digestToast(rows: MyWorkRow[], today: string, dismissed?: DismissedDueMap): ToastPlan | null {
  const active = filterActiveDueAlarms(rows, today, dismissed);
  const g = groupByDue(active, today);
  const review = active.filter((r) => r.kind === 'review').length;
  const parts = [
    g.today.length && `오늘 마감 ${g.today.length}건`,
    g.overdue.length && `지남 ${g.overdue.length}건`,
    review && `검토 대기 ${review}건`,
  ].filter(Boolean);
  return parts.length ? { title: '오늘 챙길 일', body: parts.join(' · '), path: '/my-tasks' } : null;
}

const RETRY_MS = 5 * 60_000;

/** 한 번 확인한다. 'retry'는 자료를 받지 못했거나 띄우지 못한 것(잠시 뒤 다시) */
export async function checkDigest(uid: string, now = () => new Date()): Promise<'wait' | 'done' | 'retry'> {
  const state = readDigestState(uid);
  // 처음 쓰는 PC에서는 지금부터 센다
  if (!state) { restartDigest(uid, now()); return 'wait'; }
  const open = () => gateAllows(currentGate(), 'other');
  if (!digestDue(readGatePrefs(uid).digest, state, now()) || !open()) return 'wait';
  try {
    const rows = await fetchMyWork(uid);
    if (!open()) return 'wait';
    const at = now();
    const toast = digestToast(rows, todayIso(at), readDismissedDueAlarms(uid));
    if (toast) await showDesktopToast(toast);
    writeDigestState(uid, { at: at.getTime(), shown: todayIso(at) });
    return 'done';
  } catch { return 'retry'; }
}

/** 레이아웃에 하나(DesktopNotifier). enabled: 데스크톱 알림이 켜져 있고 서버에 닿는다 */
export function useDailyDigest(uid: string | null | undefined, enabled: boolean): void {
  useEffect(() => {
    if (!isTauri || !uid || !enabled) return;
    let busy = false;
    let notBefore = 0;
    const tick = async () => {
      if (busy || Date.now() < notBefore) return;
      busy = true;
      try { if (await checkDigest(uid) === 'retry') notBefore = Date.now() + RETRY_MS; } finally { busy = false; }
    };
    const first = setTimeout(() => void tick(), 5_000);
    const timer = setInterval(() => void tick(), 30_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [uid, enabled]);
}
