// 음성 채널 옆 채팅: 서버 지원 여부, 열고 닫기와 기억, 메시지 링크, 스레드, 안 읽음 표시
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useSearchParams } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const voice = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock('../components/ui', () => ({ useToast: () => vi.fn(), useAsk: () => vi.fn(async () => true) }));
vi.mock('./voice', async (orig) => ({ ...(await orig<typeof import('./voice')>()), voiceClient: () => ({}), useVoice: () => voice.state }));
vi.mock('./CallParts', () => ({ CallBanner: () => null, CallButton: () => null, CallRecord: () => null, CallScreens: () => null, isCallRecord: () => false }));

import { VoiceChannel } from './VoiceChat';
import { ChatController } from './controller';
import { applyPage, applySync, ChatStore, emptyData, hasFeature, type ChatData } from './store';
import type { ChannelView, Message } from './protocol';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-11T05:00:00.000Z';
const IDLE = { channelId: null, phase: 'idle', muted: false, deafened: false, speaking: [], error: null, screens: [], canScreenShare: false, screenSharing: false, pttHeld: false };
const room: ChannelView = {
  id: 7, kind: 'public', name: '작전실', topic: '', created_by: BOB, created_at: TS, archived_at: null, is_default: false, last_seq: 2, member_count: 2,
  dm_user_ids: [], mode: 'voice', voice_user_ids: [], invite: null,
  me: { role: 'member', joined_at: TS, last_read_seq: 0, notify_level: 'mentions', muted: false, starred: false, unread_count: 2, mention_count: 1 },
};
const msg = (id: number, o: Partial<Message> = {}): Message => ({
  id, channel_id: 7, seq: id, thread_root_id: null, user_id: BOB, kind: 'user', body: `메시지 ${id}`, client_msg_id: null, via: null, is_ai: false, created_at: TS,
  edited_at: null, deleted_at: null, reply_count: 0, last_reply_at: null, mentions: [], files: [], reactions: [], title: null, ...o,
});
function data(features: string[]): ChatData {
  const user = { role: 'editor' as const, status: 'active' as const, job: null, is_ai: false, delegate_id: null, deleted: false };
  const d = applySync(emptyData(), {
    epoch: 'e', sync_event_id: 1, me: { id: ME, display_name: '나', ...user }, users: [{ id: BOB, display_name: '밥', ...user }], channels: [room],
    prefs: { enabled: true, dm: true, mention: true, thread_reply: true },
  });
  return applyPage({ ...d, features }, 7, { messages: [msg(1), msg(2)], has_more_before: false, has_more_after: false }, 'latest');
}
const fakeCtl = () => ({ store: new ChatStore(), setOpen: vi.fn(), loadLatest: vi.fn(async () => {}), loadReplies: vi.fn(async () => {}), locate: vi.fn(async () => msg(1)), markRead: vi.fn(async () => {}), typing: vi.fn(), send: vi.fn(async () => {}) });

function Page({ d, ctl }: { d: ChatData; ctl: ReturnType<typeof fakeCtl> }) {
  const [sp] = useSearchParams();
  const l = useLocation();
  return <><VoiceChannel ctl={ctl as unknown as ChatController} data={d} channel={d.channels[7]} uid={ME} focusId={Number(sp.get('m')) || null} threadId={Number(sp.get('t')) || null}
    onOpenThread={vi.fn()} onCloseThread={vi.fn()} readOnly={false} /><output data-testid="where">{l.search}</output></>;
}
function show(d: ChatData, at = '/chat/c/7') {
  const ctl = fakeCtl();
  render(<MemoryRouter initialEntries={[at]}><Routes><Route path="*" element={<Page d={d} ctl={ctl} />} /></Routes></MemoryRouter>);
  return ctl;
}
const panel = () => screen.queryByRole('region', { name: '작전실 대화' });

beforeEach(() => { localStorage.clear(); voice.state = { ...IDLE }; });
afterEach(cleanup);

describe('음성 채널 옆 채팅', () => {
  it('옛 서버면 단추도 패널도 없다(링크로 들어와도)', () => {
    show(data([]), '/chat/c/7?m=1');
    expect(screen.getByRole('region', { name: '작전실 음성 채널' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /채팅/ })).toBeNull();
    expect(panel()).toBeNull();
  });

  it('들어가 있지 않으면 접혀 있고 안 읽은 수를 알린다. 열면 대화와 입력칸이 보이고 선택을 기억한다', async () => {
    const ctl = show(data(['voice_chat']));
    expect(panel()).toBeNull();
    const open = screen.getByRole('button', { name: '채팅 열기 (안 읽은 메시지 2개)' });
    expect(open.parentElement?.querySelector('.chat-ch-badge')?.textContent).toBe('1');
    expect(ctl.setOpen).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(panel()).toBeTruthy();
    expect(screen.getByLabelText('작전실에 메시지')).toBeTruthy();
    expect(ctl.setOpen).toHaveBeenLastCalledWith(7, null);
    await waitFor(() => expect(ctl.markRead).toHaveBeenCalledWith(7, 2));
    cleanup();
    show(data(['voice_chat']));
    expect(panel()).toBeTruthy();
  });

  it('음성에 들어가 있으면 처음부터 펼친다. 한 번 닫으면 닫힌 채로 둔다', () => {
    voice.state = { ...IDLE, channelId: 7, phase: 'connected' };
    show(data(['voice_chat']));
    expect(panel()).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: '채팅 닫기' })[0]);
    expect(panel()).toBeNull();
    cleanup();
    show(data(['voice_chat']));
    expect(panel()).toBeNull();
  });

  it('메시지 링크로 들어오면 펼치고, 닫으면 주소의 메시지도 지운다', () => {
    const ctl = show(data(['voice_chat']), '/chat/c/7?m=1');
    expect(ctl.locate).toHaveBeenCalledWith(1);
    expect(panel()).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: '채팅 닫기' })[0]);
    expect(panel()).toBeNull();
    expect(screen.getByTestId('where').textContent).toBe('');
  });

  it('스레드는 같은 자리에서 열리고 이 채널을 보고 있는 것으로 둔다', () => {
    const ctl = show(data(['voice_chat']), '/chat/c/7?t=1');
    expect(screen.getByRole('complementary', { name: '스레드' })).toBeTruthy();
    expect(panel()).toBeNull();
    expect(ctl.setOpen).toHaveBeenLastCalledWith(7, 1);
  });
});

describe('서버 기능 묻기', () => {
  const start = async (meta: () => Promise<unknown>) => {
    let status: (s: { state: 'live' }) => void = () => {};
    const request = vi.fn(async (r: string) => (r === 'meta' ? meta() : {}));
    const c = new ChatController({
      userId: ME, getTicket: async () => ({ ticket: 't', directory: 'd' }),
      transport: { session: async () => ({ has_session: true, endpoint: true, status: null }), request, connect: async () => {}, disconnect: async () => {} } as never,
      listen: { frame: async () => () => {}, status: async (f: never) => { status = f; return () => {}; } } as never,
    });
    await c.start();
    return { c, live: () => status({ state: 'live' }) };
  };
  it('붙을 때마다 묻는다. 옛 서버(features 없음)는 빈 목록', async () => {
    let features: string[] | undefined;
    const { c, live } = await start(async () => ({ server_version: 'x', features }));
    live();
    await waitFor(() => expect(c.store.get().features).toEqual([]));
    features = ['voice_chat'];
    live();
    await waitFor(() => expect(hasFeature(c.store.get(), 'voice_chat')).toBe(true));
    c.dispose();
  });
});
