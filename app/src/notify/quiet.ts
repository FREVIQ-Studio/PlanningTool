// 조용한 시간 계산(순수 함수). 시각은 이 PC의 현지 시각이다.

export interface QuietRule {
  /** 시작하는 요일(0 일요일 ~ 6 토요일) */
  days: number[];
  /** HH:MM */
  start: string;
  /** HH:MM. 시작보다 이르거나 같으면 다음 날이다 */
  end: string;
}

/** 화면에 보이는 요일 순서: 월~일 */
export const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const DAY_LABEL = ['일', '월', '화', '수', '목', '금', '토'];
export const WEEKDAYS = [1, 2, 3, 4, 5];
export const MAX_RULES = 10;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isTime = (v: unknown): v is string => typeof v === 'string' && HHMM.test(v);
export const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const cleanDays = (v: unknown): number[] | null => (Array.isArray(v)
  ? DAY_ORDER.filter((d) => v.includes(d)) : null);

export const isOvernight = (r: Pick<QuietRule, 'start' | 'end'>): boolean => minutesOf(r.end) <= minutesOf(r.start);

/** 지금이 시간대 중 하나에 드는가. 자정을 넘는 시간대는 시작한 날의 요일을 따른다 */
export function inQuiet(rules: QuietRule[], now: Date): boolean {
  const m = now.getHours() * 60 + now.getMinutes();
  const day = now.getDay();
  const prev = (day + 6) % 7;
  return rules.some((r) => {
    const s = minutesOf(r.start);
    const e = minutesOf(r.end);
    if (s < e) return r.days.includes(day) && m >= s && m < e;
    return (r.days.includes(day) && m >= s) || (r.days.includes(prev) && m < e);
  });
}

/** 지금 조용한 시간이면 끝나는 때. 겹치거나 이어진 시간대는 이어서 본다. 조용하지 않거나 일주일 내내면 null */
export function quietUntil(rules: QuietRule[], now: Date): Date | null {
  if (!inQuiet(rules, now)) return null;
  const t = new Date(now);
  t.setSeconds(0, 0);
  for (let i = 0; i < 7 * 24 * 60; i++) {
    t.setMinutes(t.getMinutes() + 1);
    if (!inQuiet(rules, t)) return t;
  }
  return null;
}

/** "09:00", 오늘이 아니면 "내일 09:00", 그 뒤면 "월요일 09:00" */
export function untilText(until: Date, now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const time = `${p(until.getHours())}:${p(until.getMinutes())}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(until) - day(now)) / 86_400_000);
  return diff === 0 ? time : diff === 1 ? `내일 ${time}` : `${DAY_LABEL[until.getDay()]}요일 ${time}`;
}
