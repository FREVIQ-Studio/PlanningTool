// 답글을 쓰지 않고 스레드 알림 받기·끄기
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('../components/ui', () => ({ useToast: () => h.toast }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ canParticipate: true, offline: false }) }));

import { MessageMenu } from './MessageMenu';
import type { Message } from './protocol';
import { ME, TS, channel, makeController, message } from './testkit';
import { canThreadNotify, readThreadNotify, threadNotifyText } from './threadNotify';
import { ThreadNotifyButton } from './ThreadNotifyButton';

const root = (id: number, min: number, o: Partial<Message> = {}) => message(id, { reply_count: 2, last_reply_at: `2026-12-11T06:${String(min).padStart(2, '0')}:00.000Z`, ...o });
const row = (m: Message) => ({ root: m, last_read_reply_id: null, unread_reply_count: 0 });
const put = (route: string, o: any) => (route === 'threadSubscribe' ? { root_id: o.params.message_id, subscribed: true } : { root_id: o.params.message_id, subscribed: false });

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
afterEach(cleanup);

describe('구독 상태 읽기', () => {
  it('내 스레드 목록에 있으면 켜짐, 그 글보다 오래된 줄이 나오면 더 읽지 않고 꺼짐', async () => {
    const { ctl, request } = makeController(() => ({ threads: [row(root(9, 30)), row(root(8, 10))], next_cursor: 'c1' }));
    expect(await readThreadNotify(ctl, root(8, 10))).toBe(true);
    request.mockClear();
    expect(await readThreadNotify(ctl, root(7, 20))).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('다음 쪽까지 찾고, 끝까지 못 보면 모른다고 한다', async () => {
    const two = makeController((_r, o) => (o.query!.cursor ? { threads: [row(root(5, 5))], next_cursor: null } : { threads: [row(root(9, 30))], next_cursor: 'c1' }));
    expect(await readThreadNotify(two.ctl, root(5, 5))).toBe(true);
    const many = makeController(() => ({ threads: [row(root(9, 30))], next_cursor: 'c' }));
    expect(await readThreadNotify(many.ctl, root(5, 5))).toBeNull();
  });
  it('답글이 없으면 내 글은 켜짐, 남의 글은 꺼짐(서버에 묻지 않는다)', async () => {
    const { ctl, request } = makeController(() => { throw new Error('묻지 않아야 한다'); });
    expect(await readThreadNotify(ctl, message(5, { user_id: ME }))).toBe(true);
    expect(await readThreadNotify(ctl, message(5))).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
  it('채널의 뿌리 메시지에만 있다(DM은 늘 알린다)', () => {
    const { ctl } = makeController(() => ({}), [channel(1), channel(2, { kind: 'dm' }), channel(3, { kind: 'private' }), channel(4, { archived_at: TS })]);
    const can = (m: Message | undefined) => canThreadNotify(ctl, m);
    expect([can(message(5)), can(message(5, { channel_id: 3 }))]).toEqual([true, true]);
    expect([can(message(5, { channel_id: 2 })), can(message(5, { channel_id: 4 })), can(message(5, { channel_id: 99 })), can(message(5, { thread_root_id: 1 })), can(message(5, { deleted_at: TS })), can(undefined)])
      .toEqual([false, false, false, false, false, false]);
  });
});

describe('받기·끄기', () => {
  it('스레드 머리의 종: 켜고 끄며, 답글이 없는 글은 고른 값을 기억한다', async () => {
    const { ctl, request } = makeController(put);
    const ui = render(<ThreadNotifyButton ctl={ctl} root={message(5)} />);
    fireEvent.click(await screen.findByRole('button', { name: '이 스레드의 답글 알림 받기' }));
    const on = await screen.findByRole('button', { name: '이 스레드의 답글 알림 끄기' });
    expect(request).toHaveBeenCalledWith('threadSubscribe', { params: { message_id: 5 } });
    expect(on.getAttribute('aria-pressed')).toBe('true');
    expect(await readThreadNotify(ctl, message(5))).toBe(true);
    await waitFor(() => expect((on as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(on);
    await screen.findByRole('button', { name: '이 스레드의 답글 알림 받기' });
    expect(request).toHaveBeenLastCalledWith('threadUnsubscribe', { params: { message_id: 5 } });
    ui.unmount();
    expect(await readThreadNotify(ctl, message(5))).toBe(false);
  });
  it('답글이 늘면 다시 확인한다(내 답글로 서버가 구독시킨다)', async () => {
    let listed: Message[] = [];
    const { ctl } = makeController(() => ({ threads: listed.map(row), next_cursor: null }));
    const ui = render(<ThreadNotifyButton ctl={ctl} root={message(5)} />);
    await screen.findByRole('button', { name: '이 스레드의 답글 알림 받기' });
    listed = [root(5, 40)];
    ui.rerender(<ThreadNotifyButton ctl={ctl} root={root(5, 40)} />);
    await screen.findByRole('button', { name: '이 스레드의 답글 알림 끄기' });
  });
  it('실패하면 그대로 두고 알린다', async () => {
    const { ctl } = makeController(() => { throw { kind: 'network', message: '연결할 수 없습니다.' }; });
    render(<ThreadNotifyButton ctl={ctl} root={message(5)} />);
    fireEvent.click(await screen.findByRole('button', { name: '이 스레드의 답글 알림 받기' }));
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('연결할 수 없습니다.', 'err'));
    expect(screen.getByRole('button', { name: '이 스레드의 답글 알림 받기' })).toBeTruthy();
  });
  it('메시지 더 보기 메뉴에서도 된다. 답글에는 없다', async () => {
    const { ctl, request } = makeController(put);
    const ui = render(<MessageMenu m={message(5)} ctl={ctl} />);
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '답글 알림 받기' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('threadSubscribe', { params: { message_id: 5 } }));
    expect(screen.queryByRole('menu')).toBeNull();
    ui.unmount();
    render(<MessageMenu m={message(6, { thread_root_id: 5, seq: null })} ctl={ctl} />);
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    expect(screen.queryByRole('menuitem', { name: /답글 알림/ })).toBeNull();
  });
  it('채널 알림을 끈 곳이면 켜도 알림 창이 뜨지 않는다고 알린다', () => {
    const ch = channel(1) as any;
    const { ctl } = makeController(() => ({}), [{ ...ch, me: { ...ch.me, notify_level: 'none' } }]);
    expect(threadNotifyText(ctl, message(5), true)).toContain('채널 알림이 꺼져');
    expect(threadNotifyText(ctl, message(5), false)).toContain('멘션한 답글은 계속');
  });
});
