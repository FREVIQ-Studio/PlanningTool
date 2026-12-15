import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '../lib/markdown';
import type { DocumentRow, Revision } from '../lib/types';
import { plainText } from '../../../cli/src/edit/plain';
import { collectText, fromRange, toRange } from './domText';

const h = vi.hoisted(() => ({ rows: null as unknown, own: [] as unknown[], rpc: vi.fn(), toast: vi.fn() }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ offline: false, canParticipate: true, canEdit: true, isAdmin: false, profile: { id: 'u1' } }) }));
vi.mock('../lib/api', () => {
  class ApiError extends Error { constructor(m: string, public code: string) { super(m); } }
  return { ApiError, rpc: h.rpc, select: async () => { if (h.rows === null) throw new ApiError('없음', 'PGRST205'); return h.rows; } };
});
vi.mock('../lib/queries/laneA', () => ({
  useComments: () => ({ data: h.own, isSuccess: true, isPending: false, error: null, refetch: vi.fn() }), useMembers: () => ({ data: [] }),
}));
vi.mock('../v050/useAiMembers', () => ({ useAiMembers: () => ({ data: [] }), withAi: (m: unknown[]) => m }));
vi.mock('../lib/native', () => ({ openExternal: vi.fn() }));
vi.mock('../components/ui', () => ({ useToast: () => h.toast, useAsk: () => vi.fn(), useRun: () => (f: () => unknown) => f(), Loading: () => null, ErrorBox: () => null }));

const { TextCommentLayer, TextComments, PriorComments } = await import('./textComments');
const { CommentThreads } = await import('../components/laneA/CommentThreads');

const doc = { id: 7, kind: 'markdown', deleted_at: null } as unknown as DocumentRow;
const rev = { id: 70, rev_no: 3, version_no: null } as unknown as Revision;
const row = (id: number, extra: object = {}) => ({ id, target_type: 'revision', target_id: 70, parent_id: null, kind: 'comment', body: `댓글 ${id}`, anchor: null,
  resolved_at: null, resolved_by: null, created_at: '2026-12-13T00:00:00Z', created_by: 'u2', author_name: '이개발', edited_at: null, deleted_at: null, ...extra });
const body = '# 전투\n\n보스 체력은 **3000**이다.\n\n<details>\n<summary>더</summary>\n\n방어력은 50\n\n</details>\n';

function show() {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>
    <TextComments doc={doc} revision={rev}>
      <TextCommentLayer doc={doc} revision={rev}><article className="doc-body"><div className="markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(body) }} /></article></TextCommentLayer>
      <CommentThreads target="revision" id={70} /><PriorComments />
    </TextComments>
  </MemoryRouter></QueryClientProvider>);
}
const selectText = (text: string) => {
  const root = document.querySelector<HTMLElement>('.markdown')!;
  const t = collectText(root);
  const i = t.text.indexOf(text);
  const sel = document.getSelection()!;
  act(() => { sel.removeAllRanges(); sel.addRange(toRange(t, i, i + text.length)!); document.dispatchEvent(new Event('selectionchange')); });
};

beforeEach(() => { h.rows = []; h.own = []; h.rpc.mockReset().mockResolvedValue(1); h.toast.mockReset(); });
afterEach(() => { document.getSelection()?.removeAllRanges(); cleanup(); });

describe('구절 댓글', () => {
  it('글을 고르면 댓글 단추가 뜨고, 보내면 고른 위치가 함께 저장된다', async () => {
    show();
    await act(async () => {});
    selectText('체력은 3000');
    fireEvent.click(await screen.findByRole('button', { name: '댓글' }));
    const box = screen.getByLabelText('댓글 내용');
    expect(document.activeElement).toBe(box);
    expect(screen.getByRole('button', { name: '구절 빼기' })).toBeTruthy();
    fireEvent.change(box, { target: { value: '근거가 있나요?' } });
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalled());
    expect(h.rpc.mock.calls[0][0]).toBe('add_comment_v2');
    expect(h.rpc.mock.calls[0][1].p).toMatchObject({ target_type: 'revision', target_id: 70, body: '근거가 있나요?', anchor: { type: 'text', quote: '체력은 3000', prefix: '전투보스', nth: 0 } });
    await waitFor(() => expect(screen.queryByRole('button', { name: '구절 빼기' })).toBeNull());
  });

  it('구절을 빼거나 고르지 않으면 전처럼 add_comment로 보낸다', async () => {
    show();
    fireEvent.change(screen.getByLabelText('댓글 내용'), { target: { value: '전체 의견' } });
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('add_comment', expect.objectContaining({ p_anchor: null })));
  });

  it('구버전 서버에서는 글을 골라도 단추가 없다', async () => {
    h.rows = null;
    show();
    await act(async () => {});
    selectText('체력은 3000');
    expect(screen.queryByRole('button', { name: '댓글' })).toBeNull();
  });

  it('댓글의 인용을 누르면 접힌 블록을 펼쳐 그 위치로 간다. 없는 구절이면 알린다', async () => {
    h.own = [row(1, { anchor: { type: 'text', quote: '방어력은 50' } }), row(2, { anchor: { type: 'text', quote: '사라진 글' } })];
    show();
    const details = document.querySelector('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '방어력은 50' }));
    expect(details.open).toBe(true);
    expect(h.toast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '사라진 글' }));
    expect(h.toast).toHaveBeenCalledOnce();
  });

  it('앞선 리비전의 댓글만 따로 모으고, 그 리비전으로 가는 길을 준다', async () => {
    h.rows = [
      { ...row(1, { target_id: 50, anchor: { type: 'text', quote: '체력은 2500' } }), document_id: 7, rev_no: 1, version_no: 1 },
      { ...row(2, { target_id: 50, parent_id: 1 }), document_id: 7, rev_no: 1, version_no: 1 },
      { ...row(3, { target_id: 60 }), document_id: 7, rev_no: 2, version_no: null },
      { ...row(4), document_id: 7, rev_no: 3, version_no: null },
      { ...row(5, { target_id: 80 }), document_id: 7, rev_no: 4, version_no: null },
    ];
    show();
    expect(await screen.findByText('이전 리비전 댓글 2개')).toBeTruthy();
    const links = [...document.querySelectorAll('.doc-cmt-prior li > a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/docs/7?tab=draft&rev=60#comment-3', '/docs/7/v/1#comment-1']);
    fireEvent.click(screen.getByText('체력은 2500'));
    expect(screen.getByRole('status').textContent).toContain('이 구절이 없습니다');
  });
});

describe('본문 글자', () => {
  it('앱이 그린 글자와 pt CLI가 만든 글자가 빈칸을 빼면 같다', () => {
    const md = [body, '> [!WARNING]\n> 주의 *문구*', '> 인용', '- 하나\n  - 둘 `x<y`\n- [ ] 할 일', '| 이름 | 값 |\n| --- | --- |\n| A & B | 1 |', '```js\nif (a < b) {}\n```', '[전투](DOC-1) ~~지움~~ a\\*b &amp; c'].join('\n\n');
    const root = document.createElement('div');
    root.innerHTML = renderMarkdown(md);
    const strip = (s: string) => s.replace(/\s+/g, '');
    expect(strip(plainText(md))).toBe(strip(collectText(root).text));
  });
  it('고른 범위와 글자 위치를 오간다', () => {
    const root = document.createElement('div');
    root.innerHTML = renderMarkdown(body);
    document.body.append(root);
    const t = collectText(root);
    const i = t.text.indexOf('은 3000이');
    expect(fromRange(t, toRange(t, i, i + 7)!)).toEqual({ start: i, end: i + 7 });
    root.remove();
  });
});
