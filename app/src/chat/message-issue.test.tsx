// 메시지 → 이슈, 메시지 링크(MSG-<번호>), 기획서·이슈 → 메신저 공유
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ toast: vi.fn(), rpc: vi.fn(), ctl: null as any, append: vi.fn(async () => 1), upload: vi.fn(async (_id: number, f: File) => `![${f.name}](a)`), image: vi.fn(async () => new Uint8Array([1])) }));
vi.mock('../components/ui', () => ({
  useToast: () => h.toast, useAsk: () => vi.fn(),
  useRun: () => async (fn: () => Promise<unknown>) => { try { return await fn(); } catch { return undefined; } },
}));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ canEdit: true, canParticipate: true, offline: false, profile: { id: 'u', display_name: '나' } }) }));
vi.mock('../lib/queries', () => ({ useBuilds: () => ({ data: [] }), useAllItems: () => ({ data: [] }) }));
vi.mock('../lib/queries/laneB', () => ({ ISSUE_PRIORITY_LABEL: { p2: '보통' }, ISSUE_TYPE_LABEL: { task: '작업' }, useInvalidateLaneB: () => vi.fn(), useMembers: () => ({ data: [] }) }));
vi.mock('../lib/api', () => ({ rpc: h.rpc, select: vi.fn() }));
vi.mock('../lib/issueAttachments', () => ({ appendRefsToIssue: h.append, uploadIssueImage: h.upload, useIssueImageDrop: () => ({ over: false, bind: {} }) }));
vi.mock('./transport', async (orig) => { const o = await orig<typeof import('./transport')>(); return { ...o, chat: { ...o.chat, image: h.image } }; });
vi.mock('./ChatProvider', async () => {
  const { useSyncExternalStore } = await import('react');
  return { useChatController: () => h.ctl, useChatData: () => useSyncExternalStore(h.ctl.store.subscribe, h.ctl.store.get), useMessengerEnabled: () => ({ enabled: true }) };
});

import { extractShareCodes, parseShareCode, shareCode, shareText, targetPath } from '../lib/shareCode';
import { renderMarkdown } from '../lib/markdown';
import { MessageIssueHost } from './MessageIssue';
import { MessageLinkPage } from './MessageLinkPage';
import { MessageMenu } from './MessageMenu';
import { quoteMessage, QUOTE_BYTES_MAX, sourceLine } from './quote';
import { ShareToChatButton } from './ShareToChat';
import { chatTargets, findTargets } from './targets';
import { fetchShareInfo } from './shareLookup';
import { setActiveController } from './session';
import { BOB, makeController, message } from './testkit';

const FILE = { id: 'f1', name: '스샷.png', content_type: 'image/png', size: 3, sha256: 'x', width: 1, height: 1, status: 'ready' } as never;
const desc = () => screen.getByPlaceholderText(/재현 방법/) as HTMLTextAreaElement;
const title = () => screen.getByPlaceholderText('무엇을 해야 하나요?') as HTMLInputElement;
const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const create = () => screen.getByRole('button', { name: '만들기', hidden: true }) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  h.rpc.mockResolvedValue(77);
  // jsdom은 showModal이 없다: 열린 dialog로 본다
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});
afterEach(cleanup);

describe('메시지 링크 MSG-<번호>', () => {
  it('읽고 쓰고 본문에서 뽑는다', () => {
    expect(parseShareCode('MSG-42')).toEqual({ kind: 'msg', id: 42 });
    expect(parseShareCode('planningtool://open/MSG-42')).toEqual({ kind: 'msg', id: 42 });
    expect(shareCode({ kind: 'msg', id: 42 })).toBe('MSG-42');
    expect(targetPath({ kind: 'msg', id: 42 })).toBe('/chat/m/42');
    expect(shareText('#일반 메시지', { kind: 'msg', id: 42 })).toContain('planningtool://open/MSG-42');
    expect(extractShareCodes('원문: MSG-42 (#일반)').map((x) => x.code)).toEqual(['MSG-42']);
    expect(parseShareCode('MSG-0')).toBeNull();
    expect(renderMarkdown('원문: MSG-42 (#일반)')).toContain('href="planningtool://open/MSG-42"');
  });

  const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname}{l.search}</output>; };
  const go = (id: number) => render(<MemoryRouter initialEntries={[`/chat/m/${id}`]}><Routes>
    <Route path="/chat/m/:id" element={<MessageLinkPage />} /><Route path="*" element={<Where />} /></Routes></MemoryRouter>);

  it('최상위 글은 그 자리로, 답글은 스레드로', async () => {
    h.ctl = makeController((_r, o) => ({ message: o.params!.message_id === 5 ? message(5) : message(6, { thread_root_id: 5, seq: null }) })).ctl;
    go(5);
    expect((await screen.findByTestId('where')).textContent).toBe('/chat/c/1?m=5');
    cleanup();
    go(6);
    expect((await screen.findByTestId('where')).textContent).toBe('/chat/c/1?m=5&t=5');
  });
  it('볼 수 없으면 안내만 하고, 연결 오류면 다시 시도할 수 있다', async () => {
    h.ctl = makeController(() => { throw { kind: 'http', status: 404, message: '메시지를 찾을 수 없습니다.' }; }).ctl;
    go(9);
    expect(await screen.findByText('볼 수 없는 메시지입니다')).toBeTruthy();
    cleanup();
    let n = 0;
    h.ctl = makeController(() => { if (!n++) throw { kind: 'network', message: '연결 실패' }; return { message: message(9) }; }).ctl;
    go(9);
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect((await screen.findByTestId('where')).textContent).toBe('/chat/c/1?m=9');
  });
  it('답글 알림으로 들어와도(m=답글) 뿌리 자리의 채널 목록을 읽는다', async () => {
    const { ctl } = makeController((r, o) => (r === 'messageList' ? { messages: [message(5)], has_more_before: false, has_more_after: false }
      : { message: o.params!.message_id === 5 ? message(5) : message(6, { thread_root_id: 5, seq: null }) }));
    await ctl.locate(6);
    expect(ctl.store.get().messages[1].items.map((m) => m.id)).toEqual([5]);
  });
  it('카드에는 쓴 사람과 채널만 싣고 본문은 싣지 않는다. 볼 수 없으면 카드 정보가 없다', async () => {
    const { ctl } = makeController((_r, o) => { if (o.params!.message_id === 8) throw { kind: 'http', status: 404, message: 'x' }; return { message: message(7, { channel_id: 2, body: '비밀' }) }; });
    setActiveController(ctl);
    const r = await fetchShareInfo('msg', ['7', '8']);
    setActiveController(null);
    expect(r.get('7')).toEqual({ title: '밥님의 메시지', extra: '밥' });
    expect(r.has('8')).toBe(false);
  });
});

describe('메시지에서 이슈 만들기', () => {
  const openFor = (m: ReturnType<typeof message>, handler: Parameters<typeof makeController>[0] = (_r, o) => ({ message: message(90, { user_id: 'me', thread_root_id: 5, seq: null, client_msg_id: o.requestId }) })) => {
    const c = makeController(handler);
    h.ctl = c.ctl;
    render(<StrictMode><MemoryRouter><MessageIssueHost ctl={c.ctl} /><MessageMenu m={m} ctl={c.ctl} /></MemoryRouter></StrictMode>);
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '이슈 만들기' }));
    return c;
  };

  it('공개 채널: 제목·인용·이미지·원문 링크를 채우고, 만든 뒤 같은 스레드에 이슈 링크를 남긴다', async () => {
    const { request } = openFor(message(5, { body: `회피 직후 벽을 뚫어요 @[밥](${BOB})\n둘째 줄`, files: [FILE] }));
    expect(title().value).toBe('회피 직후 벽을 뚫어요 @밥');
    expect(desc().value).toMatch(/^> \*\*밥\*\*[\s\S]*> 회피 직후 벽을 뚫어요 @밥\n> 둘째 줄\n\n원문: MSG-5 \(#일반\)$/);
    expect(create().disabled).toBe(true);   // 이미지를 받는 동안
    await waitFor(() => expect(create().disabled).toBe(false));
    fireEvent.click(create());
    await waitFor(() => expect(request).toHaveBeenCalledWith('messageSend', expect.objectContaining({ params: { channel_id: 1 }, body: expect.objectContaining({ thread_root_id: 5, body: '이슈로 등록했습니다: ISSUE-77' }) })));
    expect(h.append).toHaveBeenCalledWith(77, ['![스샷.png](a)'], expect.stringContaining('원문: MSG-5'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('이미지를 빼면 가져온 것만 빠지고, 이슈에 올라가지 않는다', async () => {
    openFor(message(5, { body: '벽을 뚫어요', files: [FILE] }));
    await waitFor(() => expect(create().disabled).toBe(false));
    expect(screen.getByText(/스샷\.png/)).toBeTruthy();
    fireEvent.click(box(/이미지 1개/));
    expect(screen.queryByText(/스샷\.png/)).toBeNull();
    fireEvent.click(create());
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('create_issue', expect.anything()));
    expect(h.upload).not.toHaveBeenCalled();
  });

  it.each([[2, 'DM'], [3, '비공개 채널']])('%s번(%s): 본문·이미지·채널 이름을 자동으로 넣지 않고 고르면 넣는다', async (channel_id) => {
    openFor(message(5, { channel_id, body: '비밀 이야기', files: [FILE] }));
    expect(title().value).toBe('');
    expect(desc().value).toBe('원문: MSG-5');
    expect(h.image).not.toHaveBeenCalled();
    expect(screen.getByText(/이슈는 팀 전체가 보므로/)).toBeTruthy();
    fireEvent.click(box(/메시지 본문/));
    expect(title().value).toBe('비밀 이야기');
    expect(desc().value).toContain('> 비밀 이야기');
    fireEvent.click(box(/메시지 본문/));
    expect(title().value).toBe('');
    expect(desc().value).toBe('원문: MSG-5');
    expect(h.image).not.toHaveBeenCalled();
  });

  it('답글이 실패해도 이슈는 한 번만 만들어지고 답글만 남는다', async () => {
    const { ctl } = openFor(message(5), () => { throw { kind: 'network', message: '끊김' }; });
    fireEvent.click(create());
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.stringContaining('ISSUE-77'), 'err'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(h.rpc.mock.calls.filter((c) => c[0] === 'create_issue')).toHaveLength(1);
    expect(ctl.store.get().pending).toMatchObject([{ state: 'failed', threadRootId: 5, body: '이슈로 등록했습니다: ISSUE-77' }]);
  });

  it('답글 남기기를 끄면 보내지 않는다', async () => {
    const { request } = openFor(message(5));
    fireEvent.click(box(/스레드에 이슈 링크/));
    fireEvent.click(create());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(request).not.toHaveBeenCalled();
  });

  it('긴 글은 이슈 설명 상한 안으로 줄인다', () => {
    const q = quoteMessage(message(1, { body: '가\n'.repeat(4000) }), '밥')!;
    expect(new TextEncoder().encode(q).length).toBeLessThan(QUOTE_BYTES_MAX + 400);
    expect(q).toContain('길어서 줄였습니다');
    expect(sourceLine(message(1), undefined)).toBe('원문: MSG-1');
  });
  it('메뉴에서 메시지 링크를 복사한다. DM이면 상대를 적지 않는다', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { ctl } = makeController(() => ({}));
    render(<MessageMenu m={message(5, { channel_id: 2 })} ctl={ctl} />);
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '메시지 링크 복사' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('[Folio] 메신저 메시지 — MSG-5  planningtool://open/MSG-5'));
  });
});

describe('메신저로 공유', () => {
  const pick = (q: string) => {
    fireEvent.click(screen.getByRole('button', { name: /메신저로 공유/ }));
    const input = screen.getByRole('textbox', { name: '보낼 곳 찾기' });
    fireEvent.change(input, { target: { value: q } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };
  it('초성으로 채널을 골라 한마디와 코드를 보낸다', async () => {
    const c = makeController((_r, o) => ({ message: message(9, { channel_id: 3, client_msg_id: o.requestId }) }));
    h.ctl = c.ctl;
    render(<ShareToChatButton title="회피 판정" target={{ kind: 'doc', id: 12, version: 3 }} />);
    pick('ㅈㅌㄱㅎ');
    fireEvent.change(screen.getByRole('textbox', { name: /한마디/ }), { target: { value: '봐 주세요' } });
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => expect(c.request).toHaveBeenCalledWith('messageSend', expect.objectContaining({ params: { channel_id: 3 }, body: expect.objectContaining({ body: '봐 주세요\n회피 판정 DOC-12@v3' }) })));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('실패하면 창에 남고 같은 요청 ID로 다시 보낸다. 닫으면 거둔다', async () => {
    let ok = false;
    const c = makeController((_r, o) => { if (!ok) throw { kind: 'network', message: '끊김' }; return { message: message(9, { channel_id: 3, client_msg_id: o.requestId }) }; });
    h.ctl = c.ctl;
    render(<ShareToChatButton title="벽 뚫림" target={{ kind: 'issue', id: 4 }} />);
    pick('전투');
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    const again = await screen.findByRole('button', { name: '다시 보내기' });
    ok = true;
    fireEvent.click(again);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const ids = c.request.mock.calls.map((x) => x[1].requestId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    ok = false;
    pick('전투');
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await screen.findByRole('button', { name: '다시 보내기' });
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(c.ctl.store.get().pending).toHaveLength(0);
  });
  it('DM이 없는 사람에게는 DM을 열어 보내고, 음성 채널은 고를 수 없다', async () => {
    const c = makeController((r, o) => (r === 'dmOpen' ? { channel: { id: 8, kind: 'dm', mode: 'chat', dm_user_ids: [], me: {} } } : { message: message(9, { channel_id: 8, client_msg_id: o.requestId }) }));
    h.ctl = c.ctl;
    render(<ShareToChatButton title="벽" target={{ kind: 'issue', id: 4 }} />);
    pick('@ㄱㅊㅅ');
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => expect(c.request.mock.calls.map((x) => x[0])).toEqual(['dmOpen', 'messageSend']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /메신저로 공유/ }));
    expect(screen.queryByText('회의')).toBeNull();
  });
  it('#은 채널만, @는 DM과 사람만. 안 읽은 곳이 먼저', () => {
    const list = chatTargets(makeController(() => ({})).ctl.store.get());
    expect(findTargets(list, '').map((t) => t.title)[0]).toBe('전투-기획');
    expect(findTargets(list, '#').every((t) => t.type === 'channel')).toBe(true);
    expect(findTargets(list, '@').map((t) => t.title).sort()).toEqual(['김철수', '밥']);
    expect(findTargets(list, '전투기획').map((t) => t.title)).toEqual(['전투-기획']);
  });
});
