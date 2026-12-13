// 언급된 대화: 원문 경로, 인용한 줄, 화면(DM 포함·버전 거르기·옛 서버에서는 숨김)
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyData, type ChatData } from './store';

const request = vi.fn();
let ctl: unknown = {};
let data: ChatData;
vi.mock('./transport', async (orig) => {
  const real = await orig<typeof import('./transport')>();
  return { ...real, chat: { ...real.chat, request: (...a: unknown[]) => request(...a) } };
});
vi.mock('./ChatProvider', () => ({ useChatController: () => ctl, useChatData: () => data }));

import { MentionedChats } from './MentionedChats';
import { messagePath, quotedLine } from './mentioned';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-11T05:00:00.000Z';
const msg = (id: number, body: string, extra = {}) => ({
  id, channel_id: 1, seq: id, thread_root_id: null, user_id: BOB, kind: 'user', body, title: null, client_msg_id: null, via: null, is_ai: false,
  created_at: TS, edited_at: null, deleted_at: null, reply_count: 0, last_reply_at: null, mentions: [], files: [], reactions: [], ...extra,
});
const hit = (id: number, body: string, extra = {}, versions: number[] = []) => ({ message: msg(id, body, extra), channel_name: '전투', channel_kind: 'public', versions });
const view = (el: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{el}</MemoryRouter></QueryClientProvider>);

beforeEach(() => {
  ctl = {};
  data = { ...emptyData(), synced: true, me: { id: ME } as never, users: { [BOB]: { id: BOB, display_name: '밥', deleted: false } as never } };
  request.mockReset();
});
afterEach(cleanup);

describe('원문 경로와 인용한 줄', () => {
  it('답글은 스레드를 열고 그 답글을 짚는다. 포스트형 글은 글 화면으로', () => {
    expect(messagePath({ id: 9, channel_id: 1, thread_root_id: null }, false)).toBe('/chat/c/1?m=9');
    expect(messagePath({ id: 9, channel_id: 1, thread_root_id: 4 }, false)).toBe('/chat/c/1?m=4&t=4&r=9');
    expect(messagePath({ id: 9, channel_id: 1, thread_root_id: null }, true)).toBe('/chat/c/1?t=9');
  });
  it('코드가 있는 줄을 고르고 긴 줄은 코드 둘레만 남긴다', () => {
    expect(quotedLine('안녕하세요\n@[밥](22222222-2222-4222-8222-222222222222) doc-12@v3 확인', 'DOC-12')).toBe('@밥 doc-12@v3 확인');
    expect(quotedLine('DOC-120 말고\nDOC-12', 'DOC-12')).toBe('DOC-12');
    const long = quotedLine(`${'가'.repeat(300)} DOC-12 ${'나'.repeat(300)}`, 'DOC-12');
    expect(long).toContain('DOC-12');
    expect(long.length).toBeLessThanOrEqual(162);
    expect(quotedLine('첫 줄\n둘째', 'DOC-12')).toBe('첫 줄');
  });
});

describe('MentionedChats', () => {
  it('기본은 DM을 빼고 부르고, 누르면 원문으로 간다', async () => {
    request.mockResolvedValue({ hits: [hit(7, 'DOC-12@v3 봐요', {}, [3]), hit(6, '답글 DOC-12', { thread_root_id: 2 })], total: 2, next_cursor: null });
    view(<MentionedChats target={{ kind: 'doc', id: 12, version: 3 }} />);
    const link = await screen.findByRole('link', { name: /DOC-12@v3 봐요/ });
    expect(link.getAttribute('href')).toBe('/chat/c/1?m=7');
    expect(link.textContent).toContain('#전투');
    expect(screen.getByRole('link', { name: /답글 DOC-12/ }).getAttribute('href')).toBe('/chat/c/1?m=2&t=2&r=6');
    expect(request.mock.calls[0]).toMatchObject(['refMessages', { query: { kind: 'doc', target: '12', include_dm: 'false', version: undefined } }]);
    fireEvent.click(screen.getByRole('button', { name: 'DM 포함' }));
    await waitFor(() => expect(request.mock.calls.at(-1)![1].query).toMatchObject({ include_dm: 'true' }));
    fireEvent.click(screen.getByRole('button', { name: 'v3만' }));
    await waitFor(() => expect(request.mock.calls.at(-1)![1].query).toMatchObject({ version: 3 }));
  });

  it('더 보기는 다음 쪽을 잇는다', async () => {
    request.mockResolvedValueOnce({ hits: [hit(7, 'ISSUE-5 하나')], total: 2, next_cursor: '7' }).mockResolvedValueOnce({ hits: [hit(3, 'ISSUE-5 둘')], total: 2, next_cursor: null });
    view(<MentionedChats target={{ kind: 'issue', id: 5 }} frame="section" />);
    fireEvent.click(await screen.findByRole('button', { name: '더 보기 (1)' }));
    expect(await screen.findByRole('link', { name: /ISSUE-5 둘/ })).toBeTruthy();
    expect(request.mock.calls[1]![1].query.cursor).toBe('7');
    expect(screen.queryByRole('button', { name: /만$/ })).toBeNull();
  });

  it('옛 서버(404)와 메신저가 꺼진 워크스페이스에서는 보이지 않는다', async () => {
    request.mockRejectedValue({ kind: 'http', code: 'PT404', message: '없음', status: 404 });
    const a = view(<MentionedChats target={{ kind: 'issue', id: 5 }} />);
    await waitFor(() => expect(a.container.textContent).toBe(''));
    cleanup();
    request.mockClear();
    ctl = null;
    expect(view(<MentionedChats target={{ kind: 'issue', id: 5 }} />).container.textContent).toBe('');
    expect(request).not.toHaveBeenCalled();
  });
});
