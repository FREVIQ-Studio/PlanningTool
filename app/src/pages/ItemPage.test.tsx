import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ItemPage } from './ItemPage';

const mocks = vi.hoisted(() => ({
  item: { id: 45, title: '장비 조사', discipline: 'dev', kind: 'feature', status: 'todo', document_id: null as number | null },
  rpc: vi.fn(), revision: vi.fn(),
}));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: null, canEdit: false, isAdmin: false }) }));
vi.mock('../lib/api', () => ({ rpc: mocks.rpc, ApiError: class extends Error {} }));
vi.mock('../lib/queries', () => ({
  useItem: () => ({ data: mocks.item }), useBuilds: () => ({ data: [] }), useCategories: () => ({ data: [] }),
  useChangeLog: () => ({ data: [] }), useDocuments: () => ({ data: [] }), useRevisionList: () => ({ data: [] }),
  useRefresh: () => vi.fn(), useRevision: () => ({}), useRevisionByVersion: mocks.revision,
}));
vi.mock('../components/RevisionBody', () => ({ RevisionBody: ({ content }: { content: string }) => <article>{content}</article> }));

beforeEach(() => {
  mocks.item.document_id = null;
  mocks.rpc.mockReset();
  mocks.revision.mockReset().mockImplementation((doc, version) => doc && version
    ? { data: { title: '공유본', content: `원본 DOC-${doc} v${version}` } } : {});
});
afterEach(cleanup);
const mount = (path: string) => {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={query}><MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/items/:id/v/:ver" element={<ItemPage />} /></Routes>
  </MemoryRouter></QueryClientProvider>);
};

it('문서 연결이 해제된 후에도 공유 코드의 명시적 출처 버전을 보여 준다', () => {
  mount('/items/45/v/2?doc=12');
  expect(screen.getByText('원본 DOC-12 v2')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'DOC-12' }).getAttribute('href')).toBe('/docs/12/v/2');
});

it('구형 공유 코드의 출처가 여러 개면 현재 문서를 자동으로 열지 않는다', async () => {
  mocks.item.document_id = 31;
  mocks.rpc.mockResolvedValueOnce([{ document_id: 12, title: '처음 기획서' }, { document_id: 31, title: '교체 기획서' }]);
  mount('/items/45/v/2');
  const source = await screen.findByRole('combobox', { name: '공유 당시 기획서' });
  expect(mocks.rpc).toHaveBeenCalledWith('item_doc_history', { p_item_id: 45 });
  expect(screen.queryByRole('article')).toBeNull();
  fireEvent.change(source, { target: { value: '12' } });
  expect(await screen.findByText('원본 DOC-12 v2')).toBeTruthy();
});

it('존재하지 않는 공유 버전을 읽으면 오류를 표시한다', async () => {
  mocks.revision.mockReturnValue({ isError: true });
  mount('/items/45/v/9?doc=12');
  await waitFor(() => expect(screen.getByText('공유된 버전(DOC-12 v9)을 찾을 수 없습니다.')).toBeTruthy());
});
