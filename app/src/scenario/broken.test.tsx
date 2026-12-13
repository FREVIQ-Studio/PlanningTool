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
const { BrokenManuscript, maybeFormer } = await import('./Broken');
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

it('구조 주석이 통째로 사라진 원고도 이전 리비전이 있을 때만 안내한다', async () => {
  const good = validated(newBook());
  const plain = '## 1화\n\n### 장면 1\n\n글\n';
  expect(maybeFormer(plain)).toBe(true);
  expect(maybeFormer('# 개요\n\n## 목표\n\n글\n')).toBe(false);
  const show = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
    <BrokenManuscript former docId={7} canEdit head={{ id: 13, rev_no: 3, title: '원고', content: plain } as Revision} />
  </MemoryRouter></QueryClientProvider>);
  h.rows = [];
  const none = show();
  await new Promise((r) => setTimeout(r, 20));
  expect(none.container.textContent).toBe('');
  none.unmount();
  h.rows = [{ id: 11, rev_no: 2, title: '원고', content: good }];
  show();
  expect(await screen.findByRole('button', { name: 'r2로 되돌리기' })).toBeTruthy();
  expect(document.body.textContent).toContain('r2까지 시나리오 원고였습니다');
});
