// 0.8.0: 채널 초대 수락과 채널 순서 (store·controller)
import { describe, expect, it, vi } from 'vitest';
import type { ChannelView, ServerEvent, User } from './protocol';
import { applyEvent, applySync, badgeCount, emptyData, isInvited, moveInOrder, orderChannels, type SyncData } from './store';
import { ChatController, type Transport } from './controller';
import { defaultChannel } from './ChatPage';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-11T05:00:00.000Z';
const user = (id: string, name: string): User => ({ id, display_name: name, role: 'editor', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false });
const channel = (id: number, o: Partial<ChannelView> = {}): ChannelView => ({
  id, kind: 'public', name: `ch${id}`, topic: '', created_by: BOB, created_at: TS, archived_at: null, is_default: false, last_seq: 10,
  member_count: 2, dm_user_ids: [], mode: 'chat', voice_user_ids: [], invite: null,
  me: { role: 'member', joined_at: TS, last_read_seq: 0, notify_level: 'all', muted: false, starred: false, unread_count: 3, mention_count: 1 },
  ...o,
});
const invited = (id: number): ChannelView => channel(id, { me: null, invite: { invited_by: BOB, invited_at: TS } });
const sync = (channels: ChannelView[], extra: Partial<SyncData> = {}): SyncData => ({
  epoch: 'ep1', sync_event_id: 5, me: user(ME, '나'), users: [user(BOB, '밥')], channels,
  prefs: { enabled: true, dm: true, mention: true, thread_reply: true }, ...extra,
});
const ev = (t: string, d: unknown, ch: number | null = 1): ServerEvent => ({ id: 9, t, ch, ts: TS, d } as unknown as ServerEvent);

describe('invites in the store', () => {
  it('sync keeps invites apart from joined channels; they add nothing to badges', () => {
    const d = applySync(emptyData(), sync([channel(1)], { invites: [invited(2), channel(3, { me: null })], channel_order: [2, 1] }));
    expect(Object.keys(d.channels)).toEqual(['1', '2']);
    expect(isInvited(d.channels[2])).toBe(true);
    expect(isInvited(d.channels[1])).toBe(false);
    expect(badgeCount(d)).toBe(1);
    expect(d.channelOrder).toEqual([2, 1]);
  });

  it('an old server (no invites, no channel_order) keeps the local order', () => {
    const d0 = { ...emptyData(), channelOrder: [5] };
    const d = applySync(d0, sync([channel(1)]));
    expect(d.channelOrder).toEqual([5]);
  });

  it('channel.invited adds, channel.uninvited removes, a joined channel is never replaced', () => {
    let d = applySync(emptyData(), sync([channel(1)]));
    d = applyEvent(d, ev('channel.invited', { channel: invited(2) }, 2));
    expect(isInvited(d.channels[2])).toBe(true);
    d = applyEvent(d, ev('channel.invited', { channel: invited(1) }, 1));
    expect(d.channels[1].me).not.toBeNull();
    d = applyEvent(d, ev('channel.uninvited', { channel_id: 2 }, 2));
    expect(d.channels[2]).toBeUndefined();
    d = applyEvent(d, ev('channel.uninvited', { channel_id: 1 }, 1));
    expect(d.channels[1]).toBeDefined();
    d = applyEvent(d, ev('channel_order.updated', { channel_ids: [1] }, null));
    expect(d.channelOrder).toEqual([1]);
  });

  it('the start channel is never an invite', () => {
    const d = applySync(emptyData(), sync([channel(5, { name: '잡담' })], { invites: [invited(2)] }));
    expect(defaultChannel(d, 2)).toBe(5);
  });
});

describe('channel order', () => {
  const byId = (a: ChannelView, b: ChannelView) => a.id - b.id;
  it('orders by my list, then the fallback for the rest', () => {
    expect(orderChannels([channel(1), channel(2), channel(3), channel(4)], [3, 1], byId).map((c) => c.id)).toEqual([3, 1, 2, 4]);
  });
  it('moves inside one group and keeps the others', () => {
    // 전체 [10, 1, 2, 3, 20], 묶음 [1, 2, 3]에서 3을 맨 위로
    expect(moveInOrder([10, 1, 2, 3, 20], [1, 2, 3], 3, 0)).toEqual([3, 1, 2, 10, 20]);
    expect(moveInOrder([1, 2, 3], [1, 2, 3], 1, 1)).toEqual([2, 1, 3]);
    const same = [1, 2, 3];
    expect(moveInOrder(same, [1, 2, 3], 2, 1)).toBe(same);
    expect(moveInOrder(same, [1, 2, 3], 9, 0)).toBe(same);
  });
});

function fake(over: Record<string, (o: Record<string, unknown>) => unknown> = {}) {
  const calls: { route: string; o: Record<string, unknown> }[] = [];
  const t = {
    request: vi.fn(async (route: string, o: Record<string, unknown> = {}) => {
      calls.push({ route, o });
      const f = over[route];
      if (f) return f(o);
      return {};
    }),
  } as unknown as Transport;
  return { t, calls };
}

describe('controller', () => {
  it('decline calls the server and drops the invite', async () => {
    const f = fake({ channelDecline: () => ({ channel_id: 2, duplicate: false }) });
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }) });
    c.store.update((d) => applySync(d, sync([channel(1)], { invites: [invited(2)] })));
    await c.decline(2);
    expect(f.calls).toEqual([{ route: 'channelDecline', o: { params: { channel_id: 2 } } }]);
    expect(c.store.get().channels[2]).toBeUndefined();
  });

  it('setOrder saves on the server; an old server (404) keeps it local and says so once', async () => {
    let old = false;
    const notify = vi.fn();
    const f = fake({ channelOrder: (o) => { if (old) throw { kind: 'http', status: 404, message: 'x' }; return { channel_ids: (o.body as { channel_ids: number[] }).channel_ids }; } });
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }), notify });
    await c.setOrder([2, 1]);
    expect(f.calls[0]).toMatchObject({ route: 'channelOrder', o: { body: { channel_ids: [2, 1] } } });
    expect(c.store.get().channelOrder).toEqual([2, 1]);
    old = true;
    await c.setOrder([1, 2]);
    await c.setOrder([2, 1]);
    expect(c.store.get().channelOrder).toEqual([2, 1]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('setOrder rolls back on other errors', async () => {
    const f = fake({ channelOrder: () => { throw { kind: 'http', status: 500, message: 'x' }; } });
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }) });
    c.store.update((d) => ({ ...d, channelOrder: [1] }));
    await expect(c.setOrder([2, 1])).rejects.toBeTruthy();
    expect(c.store.get().channelOrder).toEqual([1]);
  });

  it('create sends invite only when choosing people for a public channel (old servers stay compatible)', async () => {
    const f = fake({ channelCreate: () => ({ channel: channel(7), duplicate: false }) });
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }) });
    await c.create('public', 'a', '', [], 'chat');
    await c.create('public', 'b', '', [], 'chat', 'selected', [BOB]);
    expect(f.calls[0].o.body).toEqual({ kind: 'public', name: 'a', topic: '', member_ids: [], mode: 'chat' });
    expect(f.calls[1].o.body).toEqual({ kind: 'public', name: 'b', topic: '', member_ids: [], mode: 'chat', invite: 'selected', invite_ids: [BOB] });
  });
});
