// v0.4.0 #1 통합 "내 할 일·검토함"
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyWorkRow } from '../lib/queries/v3';

const rows = vi.hoisted(() => ({ value: [] as MyWorkRow[] }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: 'me', display_name: '나' } }) }));
vi.mock('../lib/queries/v3', () => ({ useMyWork: () => ({ data: rows.value, isLoading: false, error: null }) }));

import { MyTasksPage, groupByDue, todayIso } from './MyTasks';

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
});
