// 재현 테스트(v0.3 버그): 보드에 이슈가 있는데 목록·"전체 빌드"·내 이슈 링크에서 안 보이던 문제.
// 원인: 빌드 선택이 비어 있으면 항상 진행 중 빌드로 되돌아가서 "전체 빌드"를 고를 수 없었고,
// 홈의 "내 미완료 이슈" 수(모든 빌드)와 링크한 보드(진행 중 빌드만)가 달랐다. ?view=list도 무시됐다.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IssueFilter } from '../lib/queries/laneB';

const filters: IssueFilter[] = [];

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ profile: { id: 'u1', display_name: '민성', role: 'editor' }, canEdit: true, canParticipate: true, isAdmin: false }),
}));

vi.mock('../lib/queries', () => ({
  useBuilds: () => ({ data: [
    { id: 2, name: '0.2.0', title: '다음', status: 'planned' },
    { id: 1, name: '0.1.0', title: '알파', status: 'active' },
  ] }),
}));

const base = {
  description: '', type: 'task', priority: 'p2', assignee_id: 'u1', assignee_name: '민성', assignee_status: 'active',
  reporter_id: 'u1', reporter_name: '민성', discipline: 'dev', build_status: 'active', item_id: null, item_title: null,
  item_document_id: null, item_pinned_revision_id: null, item_pinned_version_no: null, due_date: null, labels: [],
  sort_key: '1000', version: 1, closed_at: null, external_url: null, external_key: null, created_at: '2026-12-09T00:00:00Z',
  updated_at: '2026-12-09T00:00:00Z', watcher_count: 0, is_watching: false, spec_link_count: 0,
};
const ALL = [
  { ...base, id: 1, title: '진행 빌드 이슈', status: 'todo', build_id: 1, build_name: '0.1.0' },
  { ...base, id: 2, title: '다음 빌드 이슈', status: 'in_progress', build_id: 2, build_name: '0.2.0' },
  { ...base, id: 3, title: '백로그 이슈', status: 'todo', build_id: null, build_name: null },
];

// 서버 list_issues의 빌드 필터만 흉내 낸다
vi.mock('../lib/queries/laneB', async (orig) => {
  const actual = await orig<typeof import('../lib/queries/laneB')>();
  return {
    ...actual,
    useIssues: (filter: IssueFilter) => {
      filters.push(filter);
      const data = ALL.filter((i) => !('build_id' in filter) ? true
        : filter.build_id === 'backlog' ? i.build_id === null : i.build_id === filter.build_id);
      return { isLoading: false, error: null, data };
    },
    useIssueStats: () => ({ data: { total: 3, by_status: { todo: 2, in_progress: 1, review: 0, done: 0, canceled: 0 }, overdue: 0, my_open: 3, my_overdue: 0, unassigned_open: 0, disabled_assignee_open: 0, completion_pct: 0 } }),
    useMembers: () => ({ data: [] }),
    useInvalidateLaneB: () => vi.fn(),
  };
});

vi.mock('../components/ui', async (orig) => {
  const actual = await orig<typeof import('../components/ui')>();
  return { ...actual, useRun: () => vi.fn(), useToast: () => vi.fn() };
});

import { IssuesBoardPage } from './IssuesBoardPage';

const renderAt = (url: string) => render(<MemoryRouter initialEntries={[url]}><IssuesBoardPage /></MemoryRouter>);

describe('이슈 보드 범위', () => {
  beforeEach(() => { filters.length = 0; });
  afterEach(cleanup);

  it('보드에 보이는 이슈는 목록 보기에도 그대로 보인다', () => {
    renderAt('/issues');
    expect(screen.getByText('진행 빌드 이슈')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '목록' }));
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getByText('진행 빌드 이슈')).toBeTruthy();
  });

  it('주소의 ?view=list로 바로 목록을 연다', () => {
    renderAt('/issues?view=list');
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('"모든 빌드·백로그"를 고르면 다른 빌드와 백로그 이슈도 보인다', () => {
    renderAt('/issues?view=list');
    expect(screen.queryByText('다음 빌드 이슈')).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: '빌드 선택' }), { target: { value: 'all' } });
    expect((screen.getByRole('combobox', { name: '빌드 선택' }) as HTMLSelectElement).value).toBe('all');
    expect(screen.getByText('다음 빌드 이슈')).toBeTruthy();
    expect(screen.getByText('백로그 이슈')).toBeTruthy();
    expect(filters.at(-1)).not.toHaveProperty('build_id');
  });

  it('내 이슈 링크(?assignee=me)는 모든 빌드의 내 이슈를 보여 준다', () => {
    renderAt('/issues?assignee=me');
    expect(screen.getByText('진행 빌드 이슈')).toBeTruthy();
    expect(screen.getByText('다음 빌드 이슈')).toBeTruthy();
    expect(screen.getByText('백로그 이슈')).toBeTruthy();
    expect(filters.at(-1)).toMatchObject({ assignee_id: 'me' });
  });
});
