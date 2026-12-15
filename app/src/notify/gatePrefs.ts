// 알림을 멈추는 때와 하루 요약(이 PC·이 사용자). 소리·모양 설정(soundPrefs, stylePrefs)과 같은 방식으로 localStorage에 둔다.
import { useSyncExternalStore } from 'react';
import { MAX_RULES, WEEKDAYS, cleanDays, isTime, type QuietRule } from './quiet';

export interface QuietPrefs {
  enabled: boolean;
  /** 조용한 시간에도 받을 것 */
  allowMentions: boolean;
  allowCalls: boolean;
  rules: QuietRule[];
}

export interface DigestPrefs {
  enabled: boolean;
  days: number[];
  /** HH:MM */
  time: string;
}

export interface GatePrefs {
  /** 내가 화면을 공유하는 동안 알림 창과 소리를 멈춘다 */
  hideWhileSharing: boolean;
  quiet: QuietPrefs;
  digest: DigestPrefs;
}

export const DEFAULT_RULE: QuietRule = { days: WEEKDAYS, start: '19:00', end: '09:00' };
export const DEFAULT_GATE_PREFS: GatePrefs = {
  hideWhileSharing: true,
  quiet: { enabled: false, allowMentions: true, allowCalls: true, rules: [DEFAULT_RULE] },
  digest: { enabled: true, days: WEEKDAYS, time: '10:00' },
};

const key = (uid: string) => `folio.notify.gate.${uid}`;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});

export function normalizeGatePrefs(raw: unknown): GatePrefs {
  const o = obj(raw);
  const q = obj(o.quiet);
  const d = obj(o.digest);
  const def = DEFAULT_GATE_PREFS;
  const rules = Array.isArray(q.rules) ? q.rules.map(obj).flatMap((r): QuietRule[] => {
    const days = cleanDays(r.days);
    return days && isTime(r.start) && isTime(r.end) ? [{ days, start: r.start, end: r.end }] : [];
  }).slice(0, MAX_RULES) : def.quiet.rules;
  return {
    hideWhileSharing: o.hideWhileSharing !== false,
    quiet: { enabled: q.enabled === true, allowMentions: q.allowMentions !== false, allowCalls: q.allowCalls !== false, rules },
    digest: { enabled: d.enabled !== false, days: cleanDays(d.days) ?? def.digest.days, time: isTime(d.time) ? d.time : def.digest.time },
  };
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
