// v0.4.0 #1 통합 "내 할 일·검토함"
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyWorkRow } from '../lib/queries/v3';

const rows = vi.hoisted(() => ({ value: [] as MyWorkRow[] }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: 'me', display_name: '나' } }) }));
vi.mock('../lib/queries/v3', () => ({ useMyWork: () => ({ data: rows.value, isLoading: false, error: null }) }));

import { MyTasksPage, groupByDue, todayIso } from './MyTasks';

beforeEach(() => localStorage.clear());
afterEach(cleanup);
const row = (p: Partial<MyWorkRow>): MyWorkRow => ({ kind: 'doc', id: 1, title: 't', due: null, path: '/docs/1', sub: '', at: '2026-12-01T00:00:00Z', ...p });

describe('마감으로 묶기', () => {
  it('지남·오늘·다음·마감 없음, 같은 날이면 검토·질문 먼저', () => {
    const g = groupByDue([
      row({ id: 1, due: '2026-12-01' }), row({ id: 2, kind: 'issue', due: '2026-12-09' }), row({ id: 3, kind: 'review', due: '2026-12-09' }),
      row({ id: 4, due: '2026-12-31' }), row({ id: 5, kind: 'question' }),
    ], '2026-12-09');
    expect(g.overdue.map((r) => r.id)).toEqual([1]);
    expect(g.today.map((r) => r.id)).toEqual([3, 2]);
    expect(g.next.map((r) => r.id)).toEqual([4]);
    expect(g.none.map((r) => r.id)).toEqual([5]);
  });
  it('오늘 날짜는 로컬 날짜', () => {
    expect(todayIso(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('화면', () => {
  it('종류별로 거르고 원본 화면으로 연결한다', () => {
    const today = todayIso();
    rows.value = [
      row({ kind: 'review', id: 7, title: '전투 시스템 r3', path: '/docs/3?tab=draft&rev=30', due: today }),
      row({ kind: 'issue', id: 8, title: '공격 구현', path: '/issues/8' }),
      row({ kind: 'question', id: 9, title: '쿨다운은?', path: '/docs/3/v/1#comment-9' }),
    ];
    render(<MemoryRouter><MyTasksPage /></MemoryRouter>);
    expect(screen.getByText('오늘')).toBeTruthy();
    expect(screen.getByRole('link', { name: '전투 시스템 r3' }).getAttribute('href')).toBe('/docs/3?tab=draft&rev=30');
    expect(screen.getByRole('link', { name: '쿨다운은?' }).getAttribute('href')).toBe('/docs/3/v/1#comment-9');
    fireEvent.click(screen.getByRole('button', { name: '내 이슈 1' }));
    expect(screen.queryByText('전투 시스템 r3')).toBeNull();
    expect(screen.getByRole('link', { name: '공격 구현' })).toBeTruthy();
  });
  it('비어 있으면 안내', () => {
    rows.value = [];
    render(<MemoryRouter><MyTasksPage /></MemoryRouter>);
    expect(screen.getByText('지금 챙길 일이 없습니다.')).toBeTruthy();
  });
  it('마감일로부터 3일 지난 항목은 숨기고, 사용자가 지운 알람은 재렌더 뒤에도 유지되며 새 날짜로 수정하면 다시 보인다', () => {
    const now = new Date();
    const shift = (days: number) => {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
      return todayIso(d);
    };
    rows.value = [
      row({ kind: 'doc', id: 11, title: '이틀 지난 문서', due: shift(-2) }),
      row({ kind: 'doc', id: 12, title: '사흘 지난 문서', due: shift(-3) }),
      row({ kind: 'issue', id: 13, title: '오늘 마감 이슈', due: shift(0) }),
    ];
    render(<MemoryRouter><MyTasksPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: '이틀 지난 문서' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '사흘 지난 문서' })).toBeNull();

    // 사용자가 직접 지우면 즉시 사라지고 다시 마운트해도 뜨지 않는다
    fireEvent.click(screen.getByRole('button', { name: '이틀 지난 문서 알람 지우기' }));
    expect(screen.queryByRole('link', { name: '이틀 지난 문서' })).toBeNull();
    cleanup();
    render(<MemoryRouter><MyTasksPage /></MemoryRouter>);
    expect(screen.queryByRole('link', { name: '이틀 지난 문서' })).toBeNull();
    expect(screen.getByRole('link', { name: '오늘 마감 이슈' })).toBeTruthy();

    // 나중에 새 미래 마감일로 바꾸면 다시 알람 대상에 나타난다
    cleanup();
    rows.value = [
      row({ kind: 'doc', id: 11, title: '이틀 지난 문서', due: shift(5) }),
      row({ kind: 'issue', id: 13, title: '오늘 마감 이슈', due: shift(0) }),
    ];
    render(<MemoryRouter><MyTasksPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: '이틀 지난 문서' })).toBeTruthy();
  });
});
