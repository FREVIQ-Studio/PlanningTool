// v0.4.0 #11 일정
import { describe, expect, it } from 'vitest';
import { dayRange, filterCalendar, timelineRows, toIcs } from './schedule';
import { parseIssueRef } from '../v040/IssueDependencies';
import type { CalendarEntry } from './types';

const e = (p: Partial<CalendarEntry>): CalendarEntry => ({ kind: 'issue_due', id: 1, title: 't', start: '2026-12-10', end: '2026-12-10', ...p });
const entries = [
  e({ kind: 'build', id: 5, title: 'Build 0.0.4', start: '2026-12-01', end: '2026-12-20' }),
  e({ kind: 'issue_due', id: 7, title: '스킬 버그', discipline: 'dev', assignee_id: 'u1', build_id: 5, blocked: true }),
  e({ kind: 'issue_due', id: 8, title: '아트', discipline: 'art3d', assignee_id: null, build_id: 6 }),
  e({ kind: 'doc_due', id: 3, title: '스킬 기획', discipline: 'planning', assignee_id: 'u2', build_ids: [5, 6] }),
  e({ kind: 'event', id: 9, title: '회의, 리뷰; 1차', start: '2026-12-15', end: '2026-12-15', description: '줄1\n줄2' }),
];

describe('캘린더 필터', () => {
  it('직군·담당자·빌드', () => {
    expect(filterCalendar(entries, { discipline: 'dev' }).map((x) => x.id)).toEqual([7]);
    expect(filterCalendar(entries, { assignee: 'u1' }).map((x) => x.id)).toEqual([7]);
    expect(filterCalendar(entries, { assignee: 'none' }).map((x) => x.id)).toEqual([8]);
    expect(filterCalendar(entries, { build: '5' }).map((x) => x.id)).toEqual([5, 7, 3]);
    expect(filterCalendar(entries, {})).toHaveLength(5);
  });
});

describe('타임라인', () => {
  it('범위에 맞춰 자르고 빌드를 먼저 둔다', () => {
    const rows = timelineRows(entries, '2026-12-05', '2026-12-31');
    expect(rows[0]).toMatchObject({ kind: 'build', startCol: 0, span: 16 });
    expect(rows.find((r) => r.entry.id === 7)).toMatchObject({ startCol: 5, span: 1, blocked: true });
    expect(timelineRows(entries, '2027-01-01', '2027-01-31')).toEqual([]);
    expect(dayRange('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });
});

describe('.ics', () => {
  it('종일 일정, 끝 날짜 다음 날, 이스케이프, CRLF', () => {
    const ics = toIcs(entries, '기획툴', new Date('2026-12-09T01:02:03Z'));
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics).toContain('UID:build-5@planningtool\r\nDTSTAMP:20261209T010203Z\r\nDTSTART;VALUE=DATE:20261201\r\nDTEND;VALUE=DATE:20261221');
    expect(ics).toContain('SUMMARY:[일정] 회의\\, 리뷰\\; 1차');
    expect(ics).toContain('DESCRIPTION:줄1\\n줄2');
    expect(ics).toContain('선행 이슈 미완료');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    for (const line of ics.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });
});

describe('이슈 번호', () => {
  it('ISSUE-12 · #12 · 12', () => {
    expect(['ISSUE-12', 'issue-12', '#12', ' 12 ', 'x12', '0'].map(parseIssueRef)).toEqual([12, 12, 12, 12, null, null]);
  });
});
