import { describe, expect, it } from 'vitest';
import { covers, iso, monthGrid, parseIso, shift, weekGrid } from './calendarDates';

describe('캘린더 날짜', () => {
  it('월 보기는 일요일부터 시작하는 주 단위 칸', () => {
    const g = monthGrid(parseIso('2026-12-15'));
    expect(iso(g[0])).toBe('2026-11-29');
    expect(g.length % 7).toBe(0);
    expect(g.map(iso)).toContain('2026-12-31');
    expect(g[0].getDay()).toBe(0);
  });
  it('주 보기는 7일', () => {
    const g = weekGrid(parseIso('2026-12-09'));
    expect(g.map(iso)).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
  });
  it('이동과 기간 포함', () => {
    expect(iso(shift(parseIso('2026-12-15'), 'month', 1))).toBe('2027-01-01');
    expect(iso(shift(parseIso('2026-12-15'), 'week', -1))).toBe('2026-12-08');
    expect(covers({ start: '2026-12-01', end: '2026-12-24' }, '2026-12-09')).toBe(true);
    expect(covers({ start: '2026-12-10', end: null }, '2026-12-09')).toBe(false);
  });
});
