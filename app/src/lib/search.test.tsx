// v0.4.0 #9 검색
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rpc: vi.fn(), offline: false }));
vi.mock('./api', () => ({ rpc: h.rpc }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: 'u1' }, offline: h.offline }) }));
vi.mock('./queries', () => ({
  useBuilds: () => ({ data: [{ id: 5, name: '0.0.4', status: 'active' }] }),
  useAllItems: () => ({ data: [{ id: 11, title: '전투 스킬 UI', build_id: 5, discipline: 'art3d' }, { id: 12, title: '스킬 데이터', build_id: 5, discipline: 'dev' }] }),
  useDocuments: () => ({ data: [{ id: 3, title: '스킬', deleted_at: null }] }),
}));
import { applyFilter, getRecent, pushRecent, searchLocal, searchRemote, titleRank, type SearchHit } from './search';
import { CommandPalette } from '../components/CommandPalette';

beforeEach(() => { localStorage.clear(); h.offline = false; });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('검색 규칙', () => {
  it('제목 우선 순위: 같음 < 앞부분 < 포함 < 본문', () => {
    expect(['스킬', '스킬 데이터', '전투 스킬', '전투'].map((t) => titleRank(t, '스킬'))).toEqual([0, 1, 2, 3]);
  });
  it('search_v2에 필터를 넘기고, 없는 서버면 예전 search로 찾은 뒤 화면에서 거른다', async () => {
    h.rpc.mockResolvedValueOnce([]);
    await searchRemote('스킬', { kinds: ['issue'], build_id: 5, discipline: null });
    expect(h.rpc).toHaveBeenCalledWith('search_v2', { p_q: '스킬', p_filter: { kinds: ['issue'], build_id: 5 } });
    h.rpc.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'PGRST202' }))
      .mockResolvedValueOnce([{ kind: 'document', id: 3, title: '전투 스킬', subtitle: 'DOC-3', snippet: null, is_draft: false, deleted: false },
        { kind: 'item', id: 1, title: '스킬', subtitle: 'ITEM-1', snippet: null, is_draft: false, deleted: false }]);
    const rows = await searchRemote('스킬', { kinds: ['document', 'item'] });
    expect(rows.map((r) => r.path)).toEqual(['/items/1', '/docs/3']);
  });
  it('직군·빌드 필터', () => {
    const rows = [{ kind: 'item', build_id: 5, discipline: 'dev' }, { kind: 'item', build_id: 6, discipline: 'dev' }, { kind: 'build', id: 5, build_id: 5, discipline: null }] as SearchHit[];
    expect(applyFilter(rows, { build_id: 5 })).toHaveLength(2);
    expect(applyFilter(rows, { discipline: 'dev' })).toHaveLength(2);
  });
  it('오프라인 로컬 검색은 캐시 제목에서 찾고 제목이 맞는 것을 먼저 둔다', () => {
    const rows = searchLocal('스킬', {}, { items: [{ id: 1, title: '전투 스킬', build_id: 5, discipline: 'dev' }] as never, documents: [{ id: 3, title: '스킬', deleted_at: null }] as never });
    expect(rows.map((r) => r.path)).toEqual(['/docs/3', '/items/1']);
  });
  it('최근 본 항목: 같은 화면은 한 번만, 최근 것이 위', () => {
    pushRecent('u1', { kind: 'document', path: '/docs/3', title: '스킬', sub: 'DOC-3' }, 1);
    pushRecent('u1', { kind: 'item', path: '/items/1', title: '항목', sub: 'ITEM-1' }, 2);
    pushRecent('u1', { kind: 'document', path: '/docs/3?tab=draft', title: '스킬', sub: 'DOC-3' }, 3);
    expect(getRecent('u1').map((r) => r.path)).toEqual(['/docs/3?tab=draft', '/items/1']);
    expect(getRecent('other')).toEqual([]);
  });
});

describe('Ctrl+K 팔레트', () => {
  const show = () => render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <CommandPalette onClose={() => {}} /> }])} />);
  it('입력이 비면 최근 본 항목을 보여 준다', () => {
    pushRecent('u1', { kind: 'document', path: '/docs/3', title: '스킬 기획', sub: 'DOC-3' });
    show();
    expect(screen.getByText('최근 본 항목')).toBeTruthy();
    expect(screen.getByText('스킬 기획')).toBeTruthy();
  });
  it('오프라인이면 캐시에서 찾고 직군 필터를 적용한다', async () => {
    h.offline = true;
    show();
    fireEvent.change(screen.getByLabelText('직군'), { target: { value: 'dev' } });
    fireEvent.change(screen.getByPlaceholderText(/검색어/), { target: { value: '스킬' } });
    await waitFor(() => expect(screen.getByText('스킬 데이터')).toBeTruthy());
    expect(screen.queryByText('전투 스킬 UI')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('오프라인');
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
