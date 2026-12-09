// 일정 (v0.4.0): 캘린더 필터, 타임라인(간트) 배치, .ics 내보내기.
import type { CalendarEntry, CalendarKind } from './types';

export interface CalendarFilter { discipline?: string; assignee?: string; build?: string }

// 빈 값은 거르지 않는다. 직군·담당자는 그 정보가 있는 종류(기획서·이슈 마감)에만 건다.
export function filterCalendar(entries: CalendarEntry[], f: CalendarFilter): CalendarEntry[] {
  const buildId = f.build ? Number(f.build) : null;
  return entries.filter((e) => {
    if (f.discipline && e.discipline !== f.discipline) return false;
    if (f.assignee && (f.assignee === 'none' ? !!e.assignee_id || e.kind === 'build' || e.kind === 'event' : e.assignee_id !== f.assignee)) return false;
    if (buildId) {
      const ids = e.kind === 'build' ? [e.id] : e.kind === 'doc_due' ? e.build_ids ?? [] : e.build_id ? [e.build_id] : [];
      if (!ids.includes(buildId)) return false;
    }
    return true;
  });
}

// ── 타임라인 ───────────────────────────────────────────────
export interface TimelineRow { key: string; label: string; kind: CalendarKind; entry: CalendarEntry; startCol: number; span: number; blocked: boolean }

const DAY = 86400000;
const toDay = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY;

// from~to 범위의 날짜 칸에 맞춰 막대를 놓는다. 범위 밖으로 나가는 부분은 자른다.
export function timelineRows(entries: CalendarEntry[], from: string, to: string): TimelineRow[] {
  const f = toDay(from), t = toDay(to);
  const order: Record<CalendarKind, number> = { build: 0, event: 1, doc_due: 2, issue_due: 3 };
  return entries.flatMap((e) => {
    const s = toDay(e.start), en = toDay(e.end ?? e.start);
    if (en < f || s > t) return [];
    const a = Math.max(s, f), b = Math.min(en, t);
    return [{ key: `${e.kind}-${e.id}`, label: e.title, kind: e.kind, entry: e, startCol: a - f, span: b - a + 1, blocked: !!e.blocked }];
  }).sort((x, y) => order[x.kind] - order[y.kind] || x.startCol - y.startCol || x.label.localeCompare(y.label));
}

export function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = toDay(from); d <= toDay(to) && out.length < 400; d++) out.push(new Date(d * DAY).toISOString().slice(0, 10));
  return out;
}

// ── .ics ──────────────────────────────────────────────────
const KIND_LABEL: Record<CalendarKind, string> = { event: '일정', doc_due: '기획서 마감', build: '빌드', issue_due: '이슈 마감' };
const icsDate = (s: string) => s.replace(/-/g, '');
const nextDay = (s: string) => new Date((toDay(s) + 1) * DAY).toISOString().slice(0, 10);
// RFC 5545: 쉼표·세미콜론·역슬래시·줄바꿈 이스케이프, 75옥텟 줄 접기
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (enc.encode(cur + ch).length > (parts.length ? 74 : 75)) { parts.push(cur); cur = ''; }
    cur += ch;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

export function toIcs(entries: CalendarEntry[], calName: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PlanningTool//v0.4.0//KO', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${esc(calName)}`];
  for (const e of entries) {
    const end = e.end ?? e.start;
    lines.push('BEGIN:VEVENT', `UID:${e.kind}-${e.id}@planningtool`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${icsDate(e.start)}`, `DTEND;VALUE=DATE:${icsDate(nextDay(end))}`,
      `SUMMARY:${esc(`[${KIND_LABEL[e.kind]}] ${e.title}`)}`);
    const desc = [e.assignee_name && `담당 ${e.assignee_name}`, e.status && `상태 ${e.status}`, e.blocked && '선행 이슈 미완료', e.description].filter(Boolean).join('\n');
    if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
