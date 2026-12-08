import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    profile: { id: 'u1', display_name: '민성', role: 'editor' },
    canEdit: true,
    canParticipate: true,
    isAdmin: false,
  }),
}));

vi.mock('../lib/queries', () => ({
  useBuilds: () => ({ data: [{ id: 1, name: '0.1.0', title: '알파', status: 'active' }] }),
  useAllItems: () => ({ data: [] }),
  useDocuments: () => ({ data: [] }),
  useChangeLog: () => ({ data: [] }),
}));

vi.mock('../lib/queries/laneB', async (orig) => {
  const actual = await orig<typeof import('../lib/queries/laneB')>();
  return {
    ...actual,
    useIssues: () => ({
      isLoading: false,
      error: null,
      data: [
        {
          id: 42, title: '인벤토리 드래그 버그', description: '', type: 'bug', status: 'in_progress', priority: 'p1',
          assignee_id: 'u1', assignee_name: '민성', assignee_status: 'active', reporter_id: 'u1', reporter_name: '민성',
          discipline: 'dev', build_id: 1, build_name: '0.1.0', build_status: 'active', item_id: null, item_title: null,
          item_document_id: null, item_pinned_revision_id: null, item_pinned_version_no: null,
          due_date: '2026-12-20', labels: ['ui', 'bug'], sort_key: '1000', version: 1, closed_at: null,
          external_url: null, external_key: null, created_at: '2026-12-09T00:00:00Z', updated_at: '2026-12-09T00:00:00Z',
          watcher_count: 1, is_watching: true, spec_link_count: 1,
        },
      ],
    }),
    useIssueStats: () => ({ data: { total: 1, by_status: { todo: 0, in_progress: 1, review: 0, done: 0, canceled: 0 }, overdue: 0, my_open: 1, my_overdue: 0, unassigned_open: 0, disabled_assignee_open: 0, completion_pct: 0 } }),
    useMembers: () => ({ data: [{ id: 'u1', display_name: '민성', role: 'editor', discipline: 'dev', status: 'active', is_ai: false }] }),
    useInvalidateLaneB: () => vi.fn(),
  };
});

vi.mock('../components/ui', async (orig) => {
  const actual = await orig<typeof import('../components/ui')>();
  return { ...actual, useRun: () => vi.fn(), useToast: () => vi.fn(), useReason: () => vi.fn() };
});

import { IssuesBoardPage } from './IssuesBoardPage';

describe('IssuesBoardPage', () => {
  it('renders 5 kanban columns, issue card, and switches to backlog view', () => {
    render(
      <MemoryRouter>
        <IssuesBoardPage />
      </MemoryRouter>,
    );

    expect(screen.getByText('Build 0.1.0 보드')).toBeTruthy();
    expect(screen.getByRole('region', { name: '할 일' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '진행 중' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '리뷰' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '완료' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '취소' })).toBeTruthy();
    expect(screen.getByText('인벤토리 드래그 버그')).toBeTruthy();
    expect(screen.getByText('ISSUE-42')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '백로그' }));
    expect(screen.getByRole('heading', { name: '백로그' })).toBeTruthy();
  });
});
