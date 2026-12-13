import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { Revision } from '../lib/types';
import { decodeBook, newBook, validated } from './model';

const h = vi.hoisted(() => ({ rows: [] as unknown[], rpc: vi.fn(), refresh: vi.fn() }));
vi.mock('../lib/api', () => ({ rpc: h.rpc, select: async () => h.rows }));
vi.mock('../lib/queries', () => ({ useRefresh: () => h.refresh }));
vi.mock('../components/ui', () => ({ Loading: () => <p>확인 중</p> }));
const { BrokenManuscript } = await import('./Broken');
afterEach(cleanup);

it('옛 앱이 글만 고쳐 깨진 원고를 마지막 정상 리비전으로 되돌린다', async () => {
  const book = newBook();
  book.chapters[0].scenes[0].body = '문이 열렸다.';
  const good = validated(book);
  const broken = good.replace('문이 열렸다.', '문이 활짝 열렸다.');
  expect(decodeBook(broken)).toBeNull();
  h.rows = [{ id: 12, rev_no: 3, title: '원고', content: broken.replace('활짝', '살짝') }, { id: 11, rev_no: 2, title: '원고', content: good }];
  h.rpc.mockResolvedValue({ rev_no: 5 });
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
    <BrokenManuscript docId={7} canEdit head={{ id: 13, rev_no: 4, title: '원고', content: broken } as Revision} />
  </MemoryRouter></QueryClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'r2로 되돌리기' }));
  await waitFor(() => expect(h.refresh).toHaveBeenCalled());
  expect(h.rpc).toHaveBeenCalledWith('save_document', expect.objectContaining({ p_id: 7, p_base_rev_no: 4, p_content: good }));
});
