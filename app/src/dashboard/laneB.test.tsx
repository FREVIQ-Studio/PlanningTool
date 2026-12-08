import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ isAdmin: true, canEdit: false, canParticipate: true, profile: { id: 'u1', display_name: '민성', role: 'viewer' } }),
}));

vi.mock('../lib/queries/laneB', async (orig) => {
  const actual = await orig<typeof import('../lib/queries/laneB')>();
  return {
    ...actual,
    useIssueStats: () => ({
      isLoading: false,
      data: {
        total: 10,
        by_status: { todo: 3, in_progress: 2, review: 1, done: 4, canceled: 0 },
        overdue: 1,
        my_open: 4,
        my_overdue: 1,
        unassigned_open: 2,
        disabled_assignee_open: 1,
        completion_pct: 40,
      },
    }),
  };
});

import { DashboardActionB, laneBCards } from './laneB';

describe('dashboard/laneB', () => {
  it('renders MyTasksCard, IssueStatusDonutCard with table toggle, and viewer action button', () => {
    render(
      <MemoryRouter>
        <DashboardActionB buildId={1} canParticipate />
        {laneBCards.map(({ id, Component }) => <Component key={id} buildId={1} />)}
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: '새 이슈' })).toBeTruthy();
    expect(screen.getByText('내 할 일')).toBeTruthy();
    expect(screen.getByText(/비활성 담당자 이슈 1건/)).toBeTruthy();
    expect(screen.getByRole('img', { name: /이슈 상태 분포/ })).toBeTruthy();
    expect(screen.getByText('40%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(screen.getByRole('table')).toBeTruthy();
  });
});
