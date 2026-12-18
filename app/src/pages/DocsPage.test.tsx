import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DocsPage } from './DocsPage';

const doc = (id: number, title: string, parent_id: number | null, sort_order = 0) => ({
  id, title, parent_id, sort_order, discipline: 'planning', kind: 'markdown', deleted_at: null, publish_state: 'draft',
  latest_version_no: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', created_by_name: '작성자', updated_by_name: null,
});
const docs = [doc(628, '회의록', null, 0), doc(629, '타겟층 보고서', 628, 0), doc(630, '세부 메모', 629, 0), doc(700, '전투 기획', null, 1)];

const mockRpc = vi.hoisted(() => vi.fn(async () => 999));
const mockRefresh = vi.hoisted(() => vi.fn());
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ canEdit: true, isAdmin: false }) }));
vi.mock('../lib/api', () => ({ rpc: mockRpc }));
vi.mock('../lib/seenMarks', () => ({ useSeenMap: () => ({}), recentMarkFor: () => null, seenAtOf: () => null }));
vi.mock('../lib/queries', () => ({ useDocuments: () => ({ data: docs }), useItemCounts: () => ({ data: [] }), useRefresh: () => mockRefresh }));
vi.mock('../components/CreateDocumentModal', () => ({ CreateDocumentModal: () => null }));

beforeEach(() => { localStorage.clear(); mockRpc.mockClear(); mockRefresh.mockClear(); });
afterEach(cleanup);
const mount = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/docs']}>
  <Routes><Route path="/docs" element={<DocsPage />} /></Routes>
</MemoryRouter></QueryClientProvider>);

it('하위가 있는 기획서는 개수와 접기 버튼을 보이고, 접힘 상태를 기억한다', () => {
  mount();
  expect(screen.getByRole('link', { name: '타겟층 보고서' })).toBeTruthy();
  const row = screen.getByRole('link', { name: '회의록' }).closest('tr')!;
  expect(within(row).getByText('(1)')).toBeTruthy();
  fireEvent.click(within(row).getByRole('button', { name: '회의록 하위 접기' }));
  expect(screen.queryByRole('link', { name: '타겟층 보고서' })).toBeNull();
  expect(JSON.parse(localStorage.getItem('docs-tree-collapsed')!)).toEqual([628]);
  cleanup();
  mount();
  expect(screen.queryByRole('link', { name: '타겟층 보고서' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '회의록 하위 펼치기' }));
  expect(screen.getByRole('link', { name: '세부 메모' })).toBeTruthy();
});

it('검색 결과에 하위 기획서의 상위 경로를 함께 보인다', () => {
  mount();
  fireEvent.change(screen.getByPlaceholderText('제목으로 찾기'), { target: { value: '메모' } });
  expect(screen.getByText('회의록 › 타겟층 보고서 ›')).toBeTruthy();
});

it('카드 보기에서 폴더 카드를 누르면 안으로 들어가고 경로로 돌아온다', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: '카드' }));
  expect(screen.queryByRole('link', { name: '타겟층 보고서' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '회의록 폴더 열기, 하위 1개' }));
  expect(screen.getByRole('navigation', { name: '폴더 경로' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '타겟층 보고서 폴더 열기, 하위 1개' }));
  expect(screen.getByRole('link', { name: '세부 메모' })).toBeTruthy();
  fireEvent.click(within(screen.getByRole('navigation', { name: '폴더 경로' })).getByRole('button', { name: '회의록' }));
  expect(screen.getByRole('button', { name: '타겟층 보고서 폴더 열기, 하위 1개' })).toBeTruthy();
  fireEvent.click(within(screen.getByRole('navigation', { name: '폴더 경로' })).getByRole('button', { name: '전체' }));
  expect(screen.getByRole('button', { name: '회의록 폴더 열기, 하위 1개' })).toBeTruthy();
});

// v0.5.4: 목록 조작으로 다시 그려도 행이 새로 만들어지지 않아 스크롤이 튀지 않는다
it('접기·펼치기 등으로 다시 그려도 다른 행 요소는 그대로다', () => {
  mount();
  const row = screen.getByRole('link', { name: '전투 기획' }).closest('tr')!;
  fireEvent.click(screen.getByRole('button', { name: '회의록 하위 접기' }));
  fireEvent.change(screen.getByPlaceholderText('제목으로 찾기'), { target: { value: '' } });
  expect(screen.getByRole('link', { name: '전투 기획' }).closest('tr')).toBe(row);
});

it('기획서를 열었다가 돌아오면 목록 스크롤 위치를 되살린다', () => {
  const mountIn = () => render(<div style={{ overflowY: 'auto', height: '200px' }} data-testid="scroller">
    <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/docs']}>
      <Routes><Route path="/docs" element={<DocsPage />} /></Routes>
    </MemoryRouter></QueryClientProvider></div>);
  mountIn();
  const sc = screen.getByTestId('scroller');
  sc.scrollTop = 321;
  fireEvent.scroll(sc);
  cleanup();
  mountIn();
  expect(screen.getByTestId('scroller').scrollTop).toBe(321);
});

function dt(extra: Partial<DataTransfer> = {}) {
  const store = new Map<string, string>();
  return {
    types: [] as string[],
    files: [] as unknown as FileList,
    effectAllowed: 'all',
    dropEffect: 'none',
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? '',
    ...extra,
  };
}

it('문서를 다른 상위 폴더 행 위로 끌어다 놓으면 하위로 이동하고 접혀 있던 폴더를 펼친다', async () => {
  localStorage.setItem('docs-tree-collapsed', JSON.stringify([628]));
  mount();
  const srcRow = screen.getByRole('link', { name: '전투 기획' }).closest('tr')!;
  const dstRow = screen.getByRole('link', { name: '회의록' }).closest('tr')!;
  const dataTransfer = dt();
  fireEvent.dragStart(srcRow, { dataTransfer });
  fireEvent.dragOver(dstRow, { dataTransfer });
  expect(dstRow.className).toContain('b-drop-into');
  fireEvent.drop(dstRow, { dataTransfer });
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('update_document_meta', {
    p_id: 700,
    p_parent_id: 628,
    p_discipline: 'planning',
  }));
  expect(mockRefresh).toHaveBeenCalledWith('document');
  expect(JSON.parse(localStorage.getItem('docs-tree-collapsed')!)).toEqual([]);
});

it('하위 문서를 최상위 드롭 영역에 놓으면 루트로 옮기고, 자기 하위 폴더 드롭은 무시한다', async () => {
  mount();
  // 1) 자기 하위 폴더(628 -> 630)로 드롭하면 RPC를 부르지 않는다
  const parentRow = screen.getByRole('link', { name: '회의록' }).closest('tr')!;
  const grandChildRow = screen.getByRole('link', { name: '세부 메모' }).closest('tr')!;
  const badDt = dt();
  fireEvent.dragStart(parentRow, { dataTransfer: badDt });
  fireEvent.dragOver(grandChildRow, { dataTransfer: badDt });
  expect(grandChildRow.className).not.toContain('b-drop-into');
  fireEvent.drop(grandChildRow, { dataTransfer: badDt });
  expect(mockRpc).not.toHaveBeenCalled();

  // 2) 하위 문서(629)를 최상위 드롭 영역에 놓으면 parent_id = null로 옮긴다
  const childRow = screen.getByRole('link', { name: '타겟층 보고서' }).closest('tr')!;
  const rootDt = dt();
  fireEvent.dragStart(childRow, { dataTransfer: rootDt });
  const rootZone = screen.getByRole('region', { name: '최상위 폴더로 이동 또는 파일 추가' });
  fireEvent.dragOver(rootZone, { dataTransfer: rootDt });
  expect(rootZone.className).toContain('b-drop-over');
  fireEvent.drop(rootZone, { dataTransfer: rootDt });
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('update_document_meta', {
    p_id: 629,
    p_parent_id: null,
    p_discipline: 'planning',
  }));
});

it('외부 마크다운 파일을 상위 폴더 행 위에 드롭하면 그 폴더 아래에 새 기획서로 추가한다', async () => {
  mount();
  const folderRow = screen.getByRole('link', { name: '회의록' }).closest('tr')!;
  const file = new File(['# 회의 안건\n내용'], '주간_회의.md', { type: 'text/markdown' });
  const fileDt = dt({ types: ['Files'], files: [file] as unknown as FileList });
  fireEvent.dragOver(folderRow, { dataTransfer: fileDt });
  expect(folderRow.className).toContain('b-drop-into');
  fireEvent.drop(folderRow, { dataTransfer: fileDt });
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('create_document', {
    p_parent_id: 628,
    p_discipline: 'planning',
    p_title: '주간_회의',
    p_content: '# 회의 안건\n내용',
  }));
  expect(mockRefresh).toHaveBeenCalledWith('document');
});

it('카드 보기에서 경로(상위 폴더·전체)로 문서를 끌어 상위 폴더나 루트로 옮긴다', async () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: '카드' }));
  fireEvent.click(screen.getByRole('button', { name: '회의록 폴더 열기, 하위 1개' }));
  fireEvent.click(screen.getByRole('button', { name: '타겟층 보고서 폴더 열기, 하위 1개' }));
  const card = screen.getByRole('link', { name: '세부 메모' }).closest('[draggable="true"]')!;
  const parentCrumb = within(screen.getByRole('navigation', { name: '폴더 경로' })).getByRole('button', { name: '회의록' });
  const crumbDt = dt();
  fireEvent.dragStart(card, { dataTransfer: crumbDt });
  fireEvent.dragOver(parentCrumb, { dataTransfer: crumbDt });
  expect(parentCrumb.className).toContain('b-drop-crumb');
  fireEvent.drop(parentCrumb, { dataTransfer: crumbDt });
  await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('update_document_meta', {
    p_id: 630,
    p_parent_id: 628,
    p_discipline: 'planning',
  }));
});
