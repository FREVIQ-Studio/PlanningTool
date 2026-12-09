// 캘린더 날짜 계산(로컬 날짜, yyyy-mm-dd 문자열). 주는 일요일부터 시작한다.
export function iso(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function parseIso(s: string) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(d: Date, n: number) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}
export function startOfWeek(d: Date) {
  return addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -d.getDay());
}
// 월 보기: 그 달을 덮는 주 단위 칸(5~6주)
export function monthGrid(anchor: Date): Date[] {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  const start = startOfWeek(first);
  const days = Math.ceil((last.getDate() + first.getDay()) / 7) * 7;
  return Array.from({ length: days }, (_, i) => addDays(start, i));
}
export function weekGrid(anchor: Date): Date[] {
  const start = startOfWeek(anchor);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}
export function shift(anchor: Date, mode: 'month' | 'week', dir: -1 | 1) {
  return mode === 'month' ? new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1) : addDays(anchor, 7 * dir);
}
// 날짜 칸에 걸치는 항목인지
export function covers(entry: { start: string; end: string | null }, day: string) {
  return entry.start <= day && (entry.end ?? entry.start) >= day;
}
export const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
