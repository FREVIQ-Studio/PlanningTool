// 메시지 고정·저장함: 상태 바꾸기, 옛 서버에서 숨김, 목록의 실시간 반영, 저장함
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../components/ui', () => ({ useToast: () => vi.fn(), useAsk: () => vi.fn(async () => true) }));

import { canUnpin, messagePath, PinsButton, SavedView } from './PinSave';
import { MessageRow } from './MessageRow';
import type { ChatController } from './controller';
import { applyEvent, applyPage, applySync, ChatStore, emptyData, setPin } from './store';
import type { ChannelView, Message, ServerEvent } from './protocol';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-13T05:00:00.000Z';
const ch: ChannelView = {
  id: 7, kind: 'public', name: '전투', topic: '', created_by: BOB, created_at: TS, archived_at: null, is_default: false, last_seq: 2, member_count: 2,
  dm_user_ids: [], mode: 'chat', voice_user_ids: [], invite: null, pin_count: 0,
  me: { role: 'member', joined_at: TS, last_read_seq: 0, notify_level: 'mentions', muted: false, starred: false, unread_count: 0, mention_count: 0 },
};
const msg = (id: number, o: Partial<Message> = {}): Message => ({
  id, channel_id: 7, seq: id, thread_root_id: null, user_id: BOB, kind: 'user', body: `메시지 ${id}`, client_msg_id: null, via: null, is_ai: false, created_at: TS,
  edited_at: null, deleted_at: null, reply_count: 0, last_reply_at: null, mentions: [], files: [], reactions: [], title: null, pinned_at: null, ...o,
});
const ev = (t: string, d: unknown) => ({ id: 9, t, ch: 7, ts: TS, d }) as ServerEvent;

function setup(features: string[] | null = ['pins', 'saved']) {
  const user = { role: 'editor' as const, status: 'active' as const, job: null, is_ai: false, delegate_id: null, deleted: false };
  const store = new ChatStore();
  store.update(() => ({
    ...applyPage(applySync(emptyData(), {
      epoch: 'e', sync_event_id: 1, me: { id: ME, display_name: '나', ...user }, users: [{ id: BOB, display_name: '밥', ...user }], channels: [ch],
      prefs: { enabled: true, dm: true, mention: true, thread_reply: true }, saved_message_ids: [2],
    }), 7, { messages: [msg(1), msg(2)], has_more_before: false, has_more_after: false }, 'latest'),
    features,
  }));
  const ctl = {
    store,
    setPinned: vi.fn(async () => {}), setSaved: vi.fn(async () => {}),
    pins: vi.fn(async () => ({ pins: [{ message: msg(1), pinned_by: ME, pinned_at: TS }, { message: msg(2), pinned_by: BOB, pinned_at: TS }], max: 50 })),
    saved: vi.fn(async () => ({ items: [{ message: msg(2), channel_name: '전투', channel_kind: 'public', saved_at: TS }], next_cursor: null })),
  };
  return { store, ctl: ctl as unknown as ChatController, spy: ctl };
}
const Live = ({ ctl, children }: { ctl: ChatController; children: (d: ReturnType<ChatStore['get']>) => React.ReactNode }) => <MemoryRouter>{children(useSyncExternalStore(ctl.store.subscribe, ctl.store.get))}</MemoryRouter>;
const row = (ctl: ChatController, id = 1) => <Live ctl={ctl}>{(d) => <MessageRow m={d.messages[7].items.find((m) => m.id === id)!} ctl={ctl} users={d.users} me={ME} members={[]} online={{}} />}</Live>;

afterEach(cleanup);

describe('상태', () => {
  it('고정 이벤트는 메시지 표시·채널 수·목록 번호를 함께 바꾼다', () => {
    let d = setup().store.get();
    const rev = d.pinRev[7];
    d = applyEvent(d, ev('pin.added', { channel_id: 7, message_id: 1, thread_root_id: null, user_id: BOB, pinned_at: TS, pin_count: 1 }));
    expect([d.messages[7].items[0].pinned_at, d.channels[7].pin_count]).toEqual([TS, 1]);
    expect(d.pinRev[7]).not.toBe(rev);
    d = applyEvent(d, ev('pin.removed', { channel_id: 7, message_id: 1, thread_root_id: null, user_id: BOB, pin_count: 0 }));
    expect([d.messages[7].items[0].pinned_at, d.channels[7].pin_count]).toEqual([null, 0]);
  });

  it('저장은 sync로 채우고 이벤트로 바꾸며, 지운 글은 저장과 고정 표시가 사라진다', () => {
    let d = setPin(setup().store.get(), 7, 2, TS, 1);
    expect(d.savedIds).toEqual({ 2: true });
    d = applyEvent(d, ev('saved.added', { message_id: 1, saved_at: TS }));
    expect(Object.keys(d.savedIds)).toEqual(['1', '2']);
    d = applyEvent(d, ev('message.deleted', { id: 2, channel_id: 7, seq: 2, author_id: BOB, thread_root_id: null }));
    expect(d.savedIds).toEqual({ 1: true });
    expect(d.messages[7].items[1].pinned_at).toBeNull();
    d = applyEvent(d, ev('saved.removed', { message_id: 1 }));
    expect(d.savedIds).toEqual({});
  });

  it('푸는 단추는 고정한 사람·글쓴이·소유자·관리자·DM에만, 이동 자리는 글 종류대로', () => {
    const d = setup().store.get();
    const other = { message: msg(1), pinned_by: BOB };
    expect(canUnpin(d, ch, other)).toBe(false);
    expect(canUnpin(d, ch, { ...other, pinned_by: ME })).toBe(true);
    expect(canUnpin(d, ch, { ...other, message: msg(1, { user_id: ME }) })).toBe(true);
    expect(canUnpin(d, { ...ch, me: { ...ch.me!, role: 'owner' } }, other)).toBe(true);
    expect(canUnpin(d, { ...ch, kind: 'dm' }, other)).toBe(true);
    expect(canUnpin({ ...d, me: { ...d.me!, role: 'admin' } }, ch, other)).toBe(true);
    expect(canUnpin(d, { ...ch, archived_at: TS }, { ...other, pinned_by: ME })).toBe(false);
    expect(messagePath(msg(5), ch)).toBe('/chat/c/7?m=5');
    expect(messagePath(msg(5, { thread_root_id: 3 }), ch)).toBe('/chat/c/7?m=3&t=3');
    expect(messagePath(msg(5), { ...ch, mode: 'forum' })).toBe('/chat/c/7?t=5');
  });
});

describe('메시지 줄', () => {
  it('옛 서버거나 아직 모르면 단추가 없다', () => {
    for (const f of [[], null]) {
      render(row(setup(f).ctl));
      expect(screen.queryByRole('button', { name: /고정|저장함/ })).toBeNull();
      cleanup();
    }
  });

  it('고정하고 저장한다. 표시는 바로 바뀐다', async () => {
    const { ctl, store, spy } = setup();
    render(row(ctl));
    fireEvent.click(screen.getByRole('button', { name: '채널에 고정' }));
    expect(spy.setPinned).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), true);
    fireEvent.click(screen.getByRole('button', { name: '저장함에 담기' }));
    expect(spy.setSaved).toHaveBeenCalledWith(1, true);
    expect(screen.queryByText('고정됨')).toBeNull();
    store.update((d) => applyEvent(setPin(d, 7, 1, TS, 1), ev('saved.added', { message_id: 1, saved_at: TS })));
    await screen.findByText('고정됨');
    expect(screen.getByText('저장함')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '고정 풀기' }));
    expect(spy.setPinned).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1 }), false);
  });

  it('보관된 채널에서는 고정 단추가 없고 저장 단추는 있다', () => {
    const { ctl, store } = setup();
    store.update((d) => ({ ...d, channels: { 7: { ...ch, archived_at: TS } } }));
    render(row(ctl));
    expect(screen.queryByRole('button', { name: '채널에 고정' })).toBeNull();
    expect(screen.getByRole('button', { name: '저장함에 담기' })).toBeTruthy();
  });
});

describe('고정 목록', () => {
  const button = (ctl: ChatController) => <Live ctl={ctl}>{(d) => <PinsButton ctl={ctl} data={d} channel={d.channels[7]} />}</Live>;

  it('열면 읽고, 풀 수 있는 것만 단추가 있다. 바뀌면 다시 읽고 Esc로 닫는다', async () => {
    const { ctl, store, spy } = setup();
    store.update((d) => setPin(setPin(d, 7, 1, TS, 1), 7, 2, TS, 2));
    render(button(ctl));
    fireEvent.click(screen.getByRole('button', { name: '고정한 메시지 2개' }));
    const pop = await screen.findByRole('dialog', { name: '고정한 메시지' });
    await within(pop).findByText('메시지 1');
    expect(within(pop).getAllByRole('button', { name: '고정 풀기' })).toHaveLength(1);
    expect(within(pop).getAllByRole('link')[0].getAttribute('href')).toBe('/chat/c/7?m=1');
    spy.pins.mockResolvedValue({ pins: [], max: 50 });
    store.update((d) => applyEvent(d, ev('pin.removed', { channel_id: 7, message_id: 1, thread_root_id: null, user_id: BOB, pin_count: 0 })));
    await within(pop).findByText(/아직 고정한 메시지가 없습니다/);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('옛 서버면 단추가 없다', () => {
    render(button(setup([]).ctl));
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('저장함', () => {
  const view = (ctl: ChatController) => <Live ctl={ctl}>{(d) => <SavedView ctl={ctl} data={d} />}</Live>;

  it('저장한 글을 보이고 뺀다. 다른 기기에서 바뀌면 다시 읽는다', async () => {
    const { ctl, store, spy } = setup();
    render(view(ctl));
    await screen.findByText('메시지 2');
    expect(screen.getByText('#전투')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '저장함에서 빼기' }));
    expect(spy.setSaved).toHaveBeenCalledWith(2, false);
    spy.saved.mockResolvedValue({ items: [], next_cursor: null });
    store.update((d) => applyEvent(d, ev('saved.removed', { message_id: 2 })));
    await screen.findByText(/저장한 메시지가 없습니다/);
  });

  it('옛 서버면 안내만 하고 부르지 않는다. 아직 모르면 기다린다', () => {
    const old = setup([]);
    render(view(old.ctl));
    expect(screen.getByText(/서버를 업데이트하면/)).toBeTruthy();
    expect(old.spy.saved).not.toHaveBeenCalled();
    cleanup();
    render(view(setup(null).ctl));
    expect(screen.queryByText(/서버를 업데이트하면/)).toBeNull();
  });
});
