// 마감·기간 알람 자동 만료(종료일 +3일 경과)와 사용자 삭제 영속화 (0.10.2)
// - 설정한 기간의 종료일(단일 날짜면 해당 날짜)로부터 3일이 지나면(D+3부터) 알람 목록·요약 팝업에서 자동 제외한다.
// - 사용자가 알람을 지우면 이 PC·사용자별 localStorage에 영구 저장되어 재실행·새로고침·폴링 뒤에도 다시 뜨지 않는다.
// - 지운 항목의 날짜(마감일/종료일)를 나중에 새 날짜로 바꾸면 저장된 날짜와 달라져 다시 알람 대상이 된다.
import { useSyncExternalStore } from 'react';

export const OVERDUE_ALARM_EXPIRY_DAYS = 3;

const DAY_MS = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function isoDayNumber(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const m = ISO_DATE_RE.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const utc = Date.UTC(y, mo - 1, d);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return Math.floor(utc / DAY_MS);
}

/** 기간(start_date~end_date) 또는 단일 마감일(due)에서 기준 종료일(YYYY-MM-DD)을 꺼낸다. */
export function effectiveAlarmEndDate(item: {
  end_date?: string | null;
  due?: string | null;
  start_date?: string | null;
}): string | null {
  const raw = item.end_date ?? item.due ?? item.start_date ?? null;
  if (!raw) return null;
  const m = ISO_DATE_RE.exec(raw.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** today(로컬 YYYY-MM-DD) 기준으로 due(종료일)로부터 며칠 지났는지 계산한다. 미래면 음수, 당일이면 0. */
export function daysPastDue(due: string | null | undefined, today: string): number | null {
  const d = isoDayNumber(due);
  const t = isoDayNumber(today);
  if (d === null || t === null) return null;
  return t - d;
}

/** 종료일로부터 expiryDays(기본 3일) 이상 지났으면 true (D+3부터 자동 제외). */
export function isDueAlarmExpired(
  due: string | null | undefined,
  today: string,
  expiryDays = OVERDUE_ALARM_EXPIRY_DAYS,
): boolean {
  const past = daysPastDue(due, today);
  return past !== null && past >= expiryDays;
}

export interface AlarmRowLike {
  kind: string;
  id: number;
  due?: string | null;
  start_date?: string | null;
  end_date?: string | null;
}

export type DismissedDueMap = Readonly<Record<string, string>>;

export function dueAlarmKey(row: Pick<AlarmRowLike, 'kind' | 'id'>): string {
  return `${row.kind}:${row.id}`;
}

export function dueAlarmSignature(row: Pick<AlarmRowLike, 'due' | 'start_date' | 'end_date'>): string {
  return effectiveAlarmEndDate(row) ?? '';
}

export function isDismissedDueAlarm(row: AlarmRowLike, dismissed: DismissedDueMap): boolean {
  const key = dueAlarmKey(row);
  return Object.prototype.hasOwnProperty.call(dismissed, key) && dismissed[key] === dueAlarmSignature(row);
}

/** 3일 경과했거나 사용자가 지운 알람 항목을 제외하고 활성 알람만 남긴다. */
export function filterActiveDueAlarms<T extends AlarmRowLike>(
  rows: readonly T[],
  today: string,
  dismissed: DismissedDueMap = EMPTY_DISMISSED,
  expiryDays = OVERDUE_ALARM_EXPIRY_DAYS,
): T[] {
  return rows.filter((row) => {
    if (isDismissedDueAlarm(row, dismissed)) return false;
    const end = effectiveAlarmEndDate(row);
    if (isDueAlarmExpired(end, today, expiryDays)) return false;
    return true;
  });
}

// ── 사용자별 영속 저장(localStorage, gatePrefs.ts와 같은 패턴) ──────

const DUE_KEY = (uid: string) => `folio.notify.dismissed-due.${uid}`;
const EMPTY_DISMISSED: DismissedDueMap = Object.freeze({});
const dueListeners = new Set<() => void>();
const subscribeDue = (l: () => void) => { dueListeners.add(l); return () => { dueListeners.delete(l); }; };
let dueCache: { uid: string; raw: string | null; value: DismissedDueMap } | null = null;

function parseDismissedDue(raw: string | null): DismissedDueMap {
  if (!raw) return EMPTY_DISMISSED;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return EMPTY_DISMISSED;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return EMPTY_DISMISSED;
  }
}

export function readDismissedDueAlarms(uid: string | null | undefined, storage?: Pick<Storage, 'getItem'>): DismissedDueMap {
  if (!uid) return EMPTY_DISMISSED;
  let raw: string | null = null;
  try { raw = (storage ?? globalThis.localStorage)?.getItem(DUE_KEY(uid)) ?? null; } catch { raw = null; }
  if (!storage && dueCache && dueCache.uid === uid && dueCache.raw === raw) return dueCache.value;
  const value = parseDismissedDue(raw);
  if (!storage) dueCache = { uid, raw, value };
  return value;
}

export function dismissDueAlarm(
  uid: string | null | undefined,
  row: AlarmRowLike,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  if (!uid) return;
  const current = readDismissedDueAlarms(uid, storage);
  const key = dueAlarmKey(row);
  const sig = dueAlarmSignature(row);
  if (current[key] === sig) return;
  const next: Record<string, string> = { ...current, [key]: sig };
  const serialized = JSON.stringify(next);
  try { (storage ?? globalThis.localStorage)?.setItem(DUE_KEY(uid), serialized); } catch { /* 이번 실행만 */ }
  if (!storage) {
    dueCache = { uid, raw: serialized, value: next };
    for (const l of dueListeners) l();
  }
}

export function useDismissedDueAlarms(uid: string | null | undefined): DismissedDueMap {
  return useSyncExternalStore(subscribeDue, () => readDismissedDueAlarms(uid));
}

// ── 알림함(🔔) 개별 삭제 영속화 ─────────────────────────────────────

const INBOX_KEY = (uid: string) => `folio.notify.dismissed-inbox.${uid}`;
const MAX_INBOX_DISMISSED = 500;
const EMPTY_INBOX: ReadonlySet<number> = new Set();
const inboxListeners = new Set<() => void>();
const subscribeInbox = (l: () => void) => { inboxListeners.add(l); return () => { inboxListeners.delete(l); }; };
let inboxCache: { uid: string; raw: string | null; value: ReadonlySet<number> } | null = null;

function parseInboxIds(raw: string | null): ReadonlySet<number> {
  if (!raw) return EMPTY_INBOX;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return EMPTY_INBOX;
    return new Set(parsed.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0));
  } catch {
    return EMPTY_INBOX;
  }
}

export function readDismissedInboxIds(uid: string | null | undefined, storage?: Pick<Storage, 'getItem'>): ReadonlySet<number> {
  if (!uid) return EMPTY_INBOX;
  let raw: string | null = null;
  try { raw = (storage ?? globalThis.localStorage)?.getItem(INBOX_KEY(uid)) ?? null; } catch { raw = null; }
  if (!storage && inboxCache && inboxCache.uid === uid && inboxCache.raw === raw) return inboxCache.value;
  const value = parseInboxIds(raw);
  if (!storage) inboxCache = { uid, raw, value };
  return value;
}

export function dismissInboxNotification(
  uid: string | null | undefined,
  id: number,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  if (!uid || !Number.isInteger(id) || id <= 0) return;
  const current = readDismissedInboxIds(uid, storage);
  if (current.has(id)) return;
  const arr = [...current, id].sort((a, b) => a - b).slice(-MAX_INBOX_DISMISSED);
  const serialized = JSON.stringify(arr);
  try { (storage ?? globalThis.localStorage)?.setItem(INBOX_KEY(uid), serialized); } catch { /* 이번 실행만 */ }
  const next = new Set(arr);
  if (!storage) {
    inboxCache = { uid, raw: serialized, value: next };
    for (const l of inboxListeners) l();
  }
}

export function useDismissedInboxIds(uid: string | null | undefined): ReadonlySet<number> {
  return useSyncExternalStore(subscribeInbox, () => readDismissedInboxIds(uid));
}
