// 0.8.0 메신저 왼쪽 목록: 참여 전 초대(흐리게, 참여·거절), 메뉴의 위로·아래로, 끌어 옮기기
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.fn();
vi.mock('../components/ui', () => ({ useToast: () => toast, useAsk: () => vi.fn(async () => true) }));

import { ChannelPanel } from './ChannelPanel';
import { applySync, emptyData, type ChatData } from './store';
import type { ChatController } from './controller';
import type { ChannelView } from './protocol';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-11T05:00:00.000Z';
const member = { role: 'member' as const, joined_at: TS, last_read_seq: 1, notify_level: 'all' as const, muted: false, starred: false, unread_count: 0, mention_count: 0 };
const ch = (id: number, name: string, o: Partial<ChannelView> = {}): ChannelView => ({
  id, kind: 'public', name, topic: '', created_by: BOB, created_at: TS, archived_at: null, is_default: false, last_seq: 5, member_count: 2,
  dm_user_ids: [], mode: 'chat', voice_user_ids: [], invite: null, me: member, ...o,
});

function data(order: number[] = []): ChatData {
  return applySync(emptyData(), {
    epoch: 'ep1', sync_event_id: 1,
    me: { id: ME, display_name: '나', role: 'editor', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false },
    users: [{ id: BOB, display_name: '밥', role: 'editor', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false }],
    channels: [ch(1, '가'), ch(2, '나'), ch(3, '다')],
    invites: [ch(9, '초대방', { me: null, invite: { invited_by: BOB, invited_at: TS } })],
    channel_order: order,
    prefs: { enabled: true, dm: true, mention: true, thread_reply: true },
  });
}
function fakeCtl() {
  return { setOrder: vi.fn(async () => {}), join: vi.fn(async () => ({})), decline: vi.fn(async () => {}), setChannelPrefs: vi.fn(), markRead: vi.fn() };
}
function renderPanel(d: ChatData, ctl = fakeCtl()) {
  render(<MemoryRouter initialEntries={['/chat/c/1']}><Routes><Route path="*" element={<ChannelPanel ctl={ctl as unknown as ChatController} data={d} canCreate uid={ME} />} /></Routes></MemoryRouter>);
  return ctl;
}
const names = () => [...document.querySelectorAll('a.chat-ch[draggable] .chat-ch-name')].map((e) => e.textContent);

beforeEach(() => { localStorage.clear(); toast.mockClear(); });
afterEach(() => cleanup());

describe('초대된 채널', () => {
  it('흐리게 보이고 링크가 아니며, 참여·거절 단추가 있다', async () => {
    const ctl = renderPanel(data());
    const row = screen.getByText('초대방').closest('.chat-ch-invited')!;
    expect(row).toBeTruthy();
    expect(row.closest('a')).toBeNull();
    expect(row.textContent).toContain('초대됨');
    fireEvent.click(screen.getByRole('button', { name: '#초대방 참여' }));
    await waitFor(() => expect(ctl.join).toHaveBeenCalledWith(9));
    fireEvent.click(screen.getByRole('button', { name: '#초대방 초대 거절' }));
    await waitFor(() => expect(ctl.decline).toHaveBeenCalledWith(9));
  });
});

describe('채널 순서', () => {
  it('내 순서대로 그린다', () => {
    renderPanel(data([3, 1]));
    expect(names()).toEqual(['다', '가', '나']);
  });

  it('메뉴의 위로 이동은 한 칸 올린 순서를 저장한다', () => {
    const ctl = renderPanel(data());
    fireEvent.contextMenu(screen.getByText('나').closest('a')!, { clientX: 40, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: '위로 이동' }));
    expect(ctl.setOrder).toHaveBeenCalledWith([2, 1, 3]);
  });

  it('맨 위에서는 위로 이동이 꺼져 있다', () => {
    renderPanel(data());
    fireEvent.contextMenu(screen.getByText('가').closest('a')!, { clientX: 40, clientY: 50 });
    expect((screen.getByRole('menuitem', { name: '위로 이동' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('menuitem', { name: '아래로 이동' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('끌어서 다른 채널 위에 놓으면 그 앞으로 옮긴다', () => {
    const ctl = renderPanel(data());
    const a = screen.getByText('가').closest('a')!;
    const c = screen.getByText('다').closest('a')!;
    const dt = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(a, { dataTransfer: dt });
    // jsdom의 끌기 이벤트에는 좌표가 없어 늘 항목의 위쪽 절반(앞에 놓기)으로 본다
    fireEvent.dragOver(c, { dataTransfer: dt });
    expect(c.className).toContain('chat-ch-drop-before');
    fireEvent.drop(c, { dataTransfer: dt });
    expect(ctl.setOrder).toHaveBeenCalledWith([2, 1, 3]);
  });
});
