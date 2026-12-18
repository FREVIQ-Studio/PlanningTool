import { beforeEach, describe, expect, it } from 'vitest';
import {
  daysPastDue,
  dismissDueAlarm,
  dismissInboxNotification,
  effectiveAlarmEndDate,
  filterActiveDueAlarms,
  isDismissedDueAlarm,
  isDueAlarmExpired,
  readDismissedDueAlarms,
  readDismissedInboxIds,
} from './dueAlarm';

beforeEach(() => localStorage.clear());

describe('기간·마감 알람 3일 자동 만료', () => {
  it('종료일로부터 D+0, D+1, D+2는 유지되고 D+3부터 자동 만료된다', () => {
    expect(daysPastDue('2026-12-10', '2026-12-09')).toBe(-1);
    expect(daysPastDue('2026-12-10', '2026-12-10')).toBe(0);
    expect(daysPastDue('2026-12-10', '2026-12-11')).toBe(1);
    expect(daysPastDue('2026-12-10', '2026-12-12')).toBe(2);
    expect(daysPastDue('2026-12-10', '2026-12-13')).toBe(3);

    expect(isDueAlarmExpired('2026-12-10', '2026-12-10')).toBe(false);
    expect(isDueAlarmExpired('2026-12-10', '2026-12-11')).toBe(false);
    expect(isDueAlarmExpired('2026-12-10', '2026-12-12')).toBe(false);
    expect(isDueAlarmExpired('2026-12-10', '2026-12-13')).toBe(true);
    expect(isDueAlarmExpired('2026-12-10', '2026-12-20')).toBe(true);
    expect(isDueAlarmExpired(null, '2026-12-13')).toBe(false);
  });

  it('월말·연말·윤년 경계와 기간(start_date~end_date)의 종료일 기준을 정확히 계산한다', () => {
    // 2024년 윤년 2월 28일 + 3일 = 3월 2일
    expect(isDueAlarmExpired('2024-02-28', '2024-03-01')).toBe(false); // 2일 지남
    expect(isDueAlarmExpired('2024-02-28', '2024-03-02')).toBe(true); // 3일 지남
    // 연말 경계 12월 30일 + 3일 = 다음해 1월 2일
    expect(isDueAlarmExpired('2026-12-30', '2027-01-01')).toBe(false);
    expect(isDueAlarmExpired('2026-12-30', '2027-01-02')).toBe(true);
    // 기간 설정은 종료일(end_date)을 기준으로 판단한다
    expect(effectiveAlarmEndDate({ start_date: '2026-12-01', end_date: '2026-12-12' })).toBe('2026-12-12');
    expect(effectiveAlarmEndDate({ start_date: '2026-12-01', end_date: null })).toBe('2026-12-01');
    const rangeRow = { kind: 'event', id: 1, start_date: '2026-12-01', end_date: '2026-12-12' };
    expect(filterActiveDueAlarms([rangeRow], '2026-12-14')).toHaveLength(1); // 종료일 +2일
    expect(filterActiveDueAlarms([rangeRow], '2026-12-15')).toHaveLength(0); // 종료일 +3일
  });
});

describe('사용자 알람 삭제 영속화와 날짜 재설정 복구', () => {
  it('지운 알람은 localStorage에 남아 재실행 뒤에도 제외되고, 사용자별로 분리된다', () => {
    const item = { kind: 'doc', id: 10, due: '2026-12-12' };
    dismissDueAlarm('user-a', item);
    expect(isDismissedDueAlarm(item, readDismissedDueAlarms('user-a'))).toBe(true);
    expect(isDismissedDueAlarm(item, readDismissedDueAlarms('user-b'))).toBe(false);
    expect(filterActiveDueAlarms([item], '2026-12-13', readDismissedDueAlarms('user-a'))).toEqual([]);
    expect(filterActiveDueAlarms([item], '2026-12-13', readDismissedDueAlarms('user-b'))).toEqual([item]);
  });

  it('지웠던 항목의 날짜를 새 미래 기간으로 수정하면 다시 알람 대상이 된다', () => {
    const oldItem = { kind: 'issue', id: 25, due: '2026-12-10' };
    dismissDueAlarm('user-a', oldItem);
    const dismissed = readDismissedDueAlarms('user-a');
    expect(filterActiveDueAlarms([oldItem], '2026-12-11', dismissed)).toEqual([]);

    const rescheduled = { kind: 'issue', id: 25, due: '2026-12-20' };
    expect(isDismissedDueAlarm(rescheduled, dismissed)).toBe(false);
    expect(filterActiveDueAlarms([rescheduled], '2026-12-20', dismissed)).toEqual([rescheduled]);
  });

  it('알림함 개별 삭제도 사용자별로 영속 저장된다', () => {
    dismissInboxNotification('user-a', 101);
    dismissInboxNotification('user-a', 105);
    expect(readDismissedInboxIds('user-a').has(101)).toBe(true);
    expect(readDismissedInboxIds('user-a').has(105)).toBe(true);
    expect(readDismissedInboxIds('user-b').has(101)).toBe(false);
  });
});
