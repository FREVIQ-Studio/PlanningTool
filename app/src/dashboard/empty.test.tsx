// 팀 서버의 예시 데이터를 지운 뒤(빌드·이슈 0건) 홈 대시보드 카드가 빈 안내를 보여 주는지 확인한다.
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ isAdmin: false, canEdit: true, canParticipate: true, profile: { id: 'u1', display_name: '민성', role: 'editor' } }),
}));
vi.mock('../lib/queries/laneA', async (orig) => ({
  ...(await orig<typeof import('../lib/queries/laneA')>()),
  useDashboardSeries: () => ({ isLoading: false, data: { points: [] } }),
  useLaneACounts: () => ({ isLoading: false, data: { ack_pending: 0, questions: 0, ai_drafts: 0 } }),
}));
vi.mock('../lib/queries/laneB', async (orig) => ({
  ...(await orig<typeof import('../lib/queries/laneB')>()),
  useIssueStats: () => ({
    isLoading: false,
    data: { total: 0, by_status: { todo: 0, in_progress: 0, review: 0, done: 0, canceled: 0 }, overdue: 0, my_open: 0, my_overdue: 0,
      unassigned_open: 0, disabled_assignee_open: 0, completion_pct: 0 },
  }),
}));

import { laneACards } from './laneA';
import { laneBCards } from './laneB';

describe('빈 서버의 홈 대시보드', () => {
  it('빌드·이슈가 0건이어도 차트 대신 빈 안내를 보여 주고 NaN이 없다', () => {
    const { container } = render(<MemoryRouter>
      {[...laneACards, ...laneBCards].map(({ id, Component }) => <Component key={id} buildId={null} />)}
    </MemoryRouter>);
    expect(screen.getByText('표시할 빌드 흐름이 없습니다.')).toBeTruthy();
    expect(screen.getByText('등록된 이슈가 없습니다.')).toBeTruthy();
    expect(container.innerHTML).not.toMatch(/NaN|Infinity|undefined/);
  });
});
