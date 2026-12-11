// 메신저 앱 쪽 순수 로직과 제어기(가짜 전송 계층) 시험
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChannelView, Message, ServerEvent, User } from './protocol';
import {
  applyEphemeral, applyEvent, applyMessage, applyPage, applySync, badgeCount, channelTitle, emptyData, mergeMessages,
  startupSummary, toggleReaction, typingUsers, type ChatData, type SyncData,
} from './store';
import { ChatController, itemPath, type Transport } from './controller';
import { parseChat } from './ChatText';
import { indexAt, offsetsOf } from './VirtualList';
import { lookupShare, setShareFetcher } from './shareLookup';
import { extractShareCodes } from '../lib/shareCode';
import { parseEndpointFile } from './ChatSettings';
import type { ConnStatus, Frame } from './transport';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-11T05:00:00.000Z';

const user = (id: string, name: string): User => ({ id, display_name: name, role: 'editor', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false });
const channel = (id: number, o: Partial<ChannelView> = {}, me: Partial<NonNullable<ChannelView['me']>> = {}): ChannelView => ({
  id, kind: 'public', name: `ch${id}`, topic: '', created_by: ME, created_at: TS, archived_at: null, is_default: false, last_seq: 10,
  member_count: 2, dm_user_ids: [], mode: 'chat', voice_user_ids: [], invite: null,
  me: { role: 'member', joined_at: TS, last_read_seq: 10, notify_level: 'all', muted: false, starred: false, unread_count: 0, mention_count: 0, ...me },
  ...o,
});
const msg = (id: number, o: Partial<Message> = {}): Message => ({
  id, channel_id: 1, seq: id, thread_root_id: null, user_id: BOB, kind: 'user', body: `m${id}`, client_msg_id: null, via: null, is_ai: false,
  created_at: TS, edited_at: null, deleted_at: null, reply_count: 0, last_reply_at: null, mentions: [], files: [], reactions: [], title: null, ...o,
});
const sync = (channels: ChannelView[], extra: Partial<SyncData> = {}): SyncData => ({
  epoch: 'ep1', sync_event_id: 5, me: user(ME, '나'), users: [user(BOB, '밥')], channels,
  prefs: { enabled: true, dm: true, mention: true, thread_reply: true }, ...extra,
});
const ev = (t: string, d: unknown, ch = 1): ServerEvent => ({ id: 9, t, ch, ts: TS, d } as unknown as ServerEvent);
const synced = (channels: ChannelView[], extra?: Partial<SyncData>): ChatData => applySync(emptyData(), sync(channels, extra));

describe('store', () => {
  it('동기화는 들어간 채널만 두고 메시지를 비운다', () => {
    const d0 = { ...emptyData(), messages: { 1: { items: [msg(1)], hasMoreBefore: false, hasMoreAfter: false } } };
    const d = applySync(d0, sync([channel(1), channel(2, { kind: 'public' }, undefined), { ...channel(3), me: null }], { online_user_ids: [BOB] }));
    expect(Object.keys(d.channels)).toEqual(['1', '2']);
    expect(d.messages).toEqual({});
    expect(d.online[BOB]).toBe(true);
    expect(d.synced).toBe(true);
  });

  it('새 메시지: 끝까지 읽은 목록에 붙이고 안 읽은 수·멘션을 센다. 내 메시지는 세지 않는다', () => {
    let d = synced([channel(1), channel(2, { kind: 'dm', name: null, dm_user_ids: [ME, BOB] })]);
    d = applyPage(d, 1, { messages: [msg(10)], has_more_before: false, has_more_after: false }, 'latest');
    d = applyEvent(d, ev('message.created', { message: msg(11, { mentions: [{ kind: 'user', target: ME }] }) }));
    d = applyEvent(d, ev('message.created', { message: msg(12, { user_id: ME }) }));
    d = applyEvent(d, ev('message.created', { message: msg(3, { channel_id: 2, seq: 11 }) }, 2));
    expect(d.messages[1].items.map((m) => m.id)).toEqual([10, 11, 12]);
    expect(d.channels[1].me).toMatchObject({ unread_count: 1, mention_count: 1 });
    expect(d.channels[1].last_seq).toBe(12);
    expect(d.channels[2].me).toMatchObject({ unread_count: 1, mention_count: 1 });
    expect(badgeCount(d)).toBe(2);
    expect(startupSummary(d)).toBe('읽지 않은 메시지 2건(멘션·DM 2건)');
  });

  it('중간을 보고 있으면 새 메시지를 목록에 붙이지 않는다', () => {
    let d = synced([channel(1)]);
    d = applyPage(d, 1, { messages: [msg(5)], has_more_before: true, has_more_after: true }, 'around');
    d = applyEvent(d, ev('message.created', { message: msg(11) }));
    expect(d.messages[1].items.map((m) => m.id)).toEqual([5]);
  });

  it('보내는 중인 메시지는 client_msg_id가 같은 이벤트로 지운다', () => {
    let d = synced([channel(1)]);
    d = { ...d, pending: [{ requestId: 'r1', channelId: 1, threadRootId: null, body: 'x', files: [], createdAt: TS, state: 'sending' }] };
    d = applyEvent(d, ev('message.created', { message: msg(11, { user_id: ME, client_msg_id: 'r1' }) }));
    expect(d.pending).toEqual([]);
  });

  it('답글은 열린 스레드에 id 순으로 붙는다', () => {
    let d = synced([channel(1)]);
    d = { ...d, threads: { 10: { root: msg(10), replies: [msg(30, { seq: null, thread_root_id: 10 })], hasMore: false } } };
    d = applyEvent(d, ev('message.created', { message: msg(20, { seq: null, thread_root_id: 10 }) }));
    expect(d.threads[10].replies.map((m) => m.id)).toEqual([20, 30]);
  });

  it('삭제·반응·읽음·나가기', () => {
    let d = synced([channel(1, {}, { last_read_seq: 5, unread_count: 5 })]);
    d = applyPage(d, 1, { messages: [msg(6), msg(7)], has_more_before: false, has_more_after: false }, 'latest');
    d = applyEvent(d, ev('message.deleted', { id: 6, channel_id: 1, seq: 6, author_id: BOB, thread_root_id: null }));
    expect(d.messages[1].items[0]).toMatchObject({ body: '', deleted_at: TS });
    expect(d.staleUnread).toEqual([1]);
    d = applyEvent(d, ev('reaction.added', { message_id: 7, channel_id: 1, thread_root_id: null, user_id: BOB, emoji: '👍' }));
    d = applyEvent(d, ev('reaction.added', { message_id: 7, channel_id: 1, thread_root_id: null, user_id: ME, emoji: '👍' }));
    expect(d.messages[1].items[1].reactions).toEqual([{ emoji: '👍', count: 2, user_ids: [BOB, ME] }]);
    d = applyEvent(d, ev('read.updated', { channel_id: 1, last_read_seq: 7, unread_count: 0, mention_count: 0 }));
    expect(d.channels[1].me).toMatchObject({ last_read_seq: 7, unread_count: 0 });
    expect(d.staleUnread).toEqual([]);
    d = applyEvent(d, ev('member.left', { channel_id: 1, user_id: ME }));
    expect(d.channels[1]).toBeUndefined();
    expect(d.messages[1]).toBeUndefined();
  });

  it('toggleReaction은 멱등이다', () => {
    const one = toggleReaction([], '🎉', ME, true);
    expect(toggleReaction(one, '🎉', ME, true)).toBe(one);
    expect(toggleReaction(one, '🎉', ME, false)).toEqual([]);
    expect(toggleReaction([], '🎉', ME, false)).toEqual([]);
  });

  it('쓰기 응답과 같은 이벤트가 겹쳐도 한 번만 있다', () => {
    let d = synced([channel(1)]);
    d = applyPage(d, 1, { messages: [msg(10)], has_more_before: false, has_more_after: false }, 'latest');
    const mine = msg(11, { user_id: ME });
    d = applyMessage(d, mine);
    d = applyEvent(d, ev('message.created', { message: mine }));
    d = applyMessage(d, { ...mine, body: '고침', edited_at: TS });
    expect(d.messages[1].items.map((m) => [m.id, m.body])).toEqual([[10, 'm10'], [11, '고침']]);
  });

  it('입력 중 표시는 6초 뒤 사라지고 나는 빠진다', () => {
    let d = synced([channel(1)]);
    d = applyEphemeral(d, { t: 'typing', ch: 1, d: { user_id: BOB, thread_root_id: null } }, 1000);
    d = applyEphemeral(d, { t: 'typing', ch: 1, d: { user_id: ME, thread_root_id: null } }, 1000);
    expect(typingUsers(d, 1, 2000)).toEqual([BOB]);
    expect(typingUsers(d, 1, 8000)).toEqual([]);
    d = applyEphemeral(d, { t: 'presence.changed', d: { user_id: BOB, status: 'offline' } });
    expect(d.online[BOB]).toBeUndefined();
  });

  it('음소거·보관·알림 끔 채널은 배지와 요약에서 빠진다', () => {
    const d = synced([
      channel(1, {}, { muted: true, unread_count: 3, mention_count: 3 }),
      channel(2, { archived_at: TS }, { unread_count: 2, mention_count: 2 }),
      channel(3, {}, { notify_level: 'none', unread_count: 4, mention_count: 0 }),
      channel(4, {}, { unread_count: 1 }),
    ]);
    expect(badgeCount(d)).toBe(0);
    expect(startupSummary(d)).toBe('읽지 않은 메시지 1건');
    expect(startupSummary(synced([channel(1)]))).toBeNull();
  });

  it('mergeMessages는 seq 순, 같은 id는 새것', () => {
    expect(mergeMessages([msg(3), msg(1)], [msg(2), { ...msg(3), body: 'new' }]).map((m) => m.body)).toEqual(['m1', 'm2', 'new']);
  });

  it('DM 제목은 상대 이름', () => {
    const d = synced([]);
    expect(channelTitle(channel(5, { kind: 'dm', name: null, dm_user_ids: [ME, BOB] }), d.users, ME)).toBe('밥');
  });
});

describe('parseChat', () => {
  it('코드 블록 안은 서식을 풀지 않는다', () => {
    const t = parseChat('앞 ```ts\n**x** DOC-1\n``` 뒤');
    expect(t.find((x) => x.t === 'pre')).toEqual({ t: 'pre', v: '**x** DOC-1' });
    expect(t.some((x) => x.t === 'share')).toBe(false);
  });
  it('채널 멘션·채널 참조·공유 코드·planningtool 링크', () => {
    const t = parseChat('@[채널](channel) #[전투-기획](c:12) DOC-12@v3 planningtool://open/ISSUE-7 planningtool://cli-login/abc');
    expect(t).toContainEqual({ t: 'broadcast', v: '채널' });
    expect(t).toContainEqual({ t: 'chanref', name: '전투-기획', id: 12 });
    expect(t).toContainEqual(expect.objectContaining({ t: 'share', code: 'DOC-12@v3', path: '/docs/12/v/3' }));
    expect(t).toContainEqual(expect.objectContaining({ t: 'share', code: 'ISSUE-7' }));
    // 공유 코드가 아닌 planningtool:// 은 링크로 만들지 않는다
    const text = t.filter((x) => x.t === 'text').map((x) => (x as { v: string }).v).join('');
    expect(text).toContain('planningtool://cli-login/abc');
  });
  it('짝이 맞지 않는 ```는 글자로 둔다', () => {
    expect(parseChat('a ``` b').some((x) => x.t === 'pre')).toBe(false);
  });
});

describe('extractShareCodes', () => {
  it('모든 코드를 한 번씩, 링크 안의 코드도', () => {
    const r = extractShareCodes('DOC-1, DOC-1. ITEM-5@DOC-2@v4 planningtool://open/BUILD-0.6.0 x-DOC-9 planningtool://cli-login/DOC-8');
    expect(r.map((x) => x.code)).toEqual(['BUILD-0.6.0', 'DOC-1', 'ITEM-5@DOC-2@v4']);
  });
});

describe('VirtualList 도우미', () => {
  it('높이와 위치', () => {
    const off = offsetsOf(['a', 'b', 'c'], new Map([['b', 100]]), 40);
    expect(off).toEqual([0, 40, 140, 180]);
    expect(indexAt(off, 0)).toBe(0);
    expect(indexAt(off, 139)).toBe(1);
    expect(indexAt(off, 140)).toBe(2);
    expect(indexAt(off, 999)).toBe(2);
  });
});

describe('shareLookup', () => {
  afterEach(() => { setShareFetcher(null); vi.useRealTimers(); });
  it('같은 종류는 모아 한 번 묻고 5분 동안 다시 묻지 않는다', async () => {
    const calls: [string, string[]][] = [];
    setShareFetcher(async (kind, ids) => { calls.push([kind, ids]); return new Map(ids.filter((i) => i !== '3').map((i) => [i, { title: `문서 ${i}` }])); });
    const [a, b, c] = await Promise.all([
      lookupShare({ kind: 'doc', id: 1 } as never), lookupShare({ kind: 'doc', id: 2 } as never), lookupShare({ kind: 'doc', id: 3 } as never),
    ]);
    expect(calls).toEqual([['doc', ['1', '2', '3']]]);
    expect([a?.title, b?.title, c]).toEqual(['문서 1', '문서 2', null]);
    await lookupShare({ kind: 'doc', id: 1 } as never);
    expect(calls.length).toBe(1);
  });
});

describe('endpoint.json', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
  it('형식 검사', () => {
    const ep = parseEndpointFile(JSON.stringify({ urls: ['https://203.0.113.5:8443', 'https://192.168.0.10:8443'], tls: { mode: 'pinned', ca_pem: [pem] }, updated_at: TS }));
    expect(ep.urls).toHaveLength(2);
    expect(() => parseEndpointFile('{')).toThrow('JSON');
    expect(() => parseEndpointFile(JSON.stringify({ urls: ['http://x:1'], tls: { mode: 'public' }, updated_at: TS }))).toThrow('urls');
  });
});

describe('itemPath', () => {
  it('스레드 답글이면 t를 붙인다', () => {
    expect(itemPath({ channel_id: 3, message_id: 9, thread_root_id: null } as never)).toBe('/chat/c/3?m=9');
    expect(itemPath({ channel_id: 3, message_id: 9, thread_root_id: 4 } as never)).toBe('/chat/c/3?m=9&t=4');
  });
});

// ── 제어기 ─────────────────────────────────────────
type Call = { route: string; o: Record<string, unknown> };
function fakeTransport(over: Partial<Record<string, (o: Record<string, unknown>) => unknown>> = {}, session = { has_session: false, endpoint: true }) {
  const calls: Call[] = [];
  const log: string[] = [];
  const t = {
    session: vi.fn(async () => ({ ...session, status: null })),
    login: vi.fn(async () => { log.push('login'); return {}; }),
    connect: vi.fn(async () => { log.push('connect'); }),
    disconnect: vi.fn(async () => { log.push('disconnect'); }),
    logout: vi.fn(async () => { log.push('logout'); }),
    poke: vi.fn(async () => {}),
    focus: vi.fn(async () => {}),
    typing: vi.fn(async () => {}),
    request: vi.fn(async (route: string, o: Record<string, unknown> = {}) => {
      calls.push({ route, o });
      const f = over[route];
      if (f) return f(o);
      throw new Error(`없는 경로 ${route}`);
    }),
  };
  return { t: t as unknown as Transport, calls, log, raw: t };
}
function listeners() {
  let frame: ((f: Frame) => void) | null = null;
  let status: ((s: ConnStatus) => void) | null = null;
  return {
    listen: {
      frame: async (fn: (f: Frame) => void) => { frame = fn; return () => { frame = null; }; },
      status: async (fn: (s: ConnStatus) => void) => { status = fn; return () => { status = null; }; },
    } as never,
    frame: (f: Frame) => frame?.(f),
    status: (s: ConnStatus) => status?.(s),
  };
}
const netErr = { kind: 'network', message: '연결 안 됨' };

describe('ChatController', () => {
  it('세션이 없으면 티켓으로 로그인한 다음 연결한다', async () => {
    const f = fakeTransport();
    const l = listeners();
    const getTicket = vi.fn(async () => ({ ticket: 't', directory: 'd' }));
    const c = new ChatController({ userId: ME, transport: f.t, getTicket, listen: l.listen });
    await c.start();
    expect(f.log).toEqual(['login', 'connect']);
    expect(getTicket).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('세션이 끝났으면(401 session_expired) 재확인 대신 새로 로그인한다', async () => {
    const f = fakeTransport({ authReverify: () => { throw { kind: 'http', status: 401, message: 'x', details: { reason: 'session_expired' } }; } }, { has_session: true, endpoint: true });
    const l = listeners();
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }), listen: l.listen });
    await c.start();
    expect(f.log).toEqual(['login', 'connect']);
    c.dispose();
  });

  it('보내기 실패(연결 끊김)는 같은 요청 ID로, 연결되면 다시 보낸다', async () => {
    let fail = true;
    const f = fakeTransport({
      messageSend: (o) => {
        if (fail) throw netErr;
        return { message: msg(11, { user_id: ME, client_msg_id: o.requestId as string, body: 'hi' }), duplicate: false };
      },
    });
    const l = listeners();
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }), listen: l.listen });
    await c.start();
    l.frame({ kind: 'sync', data: sync([channel(1)]) });
    await c.send(1, 'hi');
    expect(c.store.get().pending).toMatchObject([{ state: 'failed', error: '연결되면 다시 보냅니다.' }]);
    fail = false;
    l.status({ state: 'live' });
    await vi.waitFor(() => expect(c.store.get().pending).toEqual([]));
    const sends = f.calls.filter((x) => x.route === 'messageSend');
    expect(sends).toHaveLength(2);
    expect(sends[0].o.requestId).toBe(sends[1].o.requestId);
    expect(sends[0].o.body).toEqual({ body: 'hi', thread_root_id: null, file_ids: [] });
    c.dispose();
  });

  it('반응은 먼저 보이고 실패하면 되돌린다', async () => {
    const f = fakeTransport({ reactionAdd: () => { throw netErr; } });
    const l = listeners();
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }), listen: l.listen });
    await c.start();
    l.frame({ kind: 'sync', data: sync([channel(1)]) });
    c.store.update((d) => applyPage(d, 1, { messages: [msg(10)], has_more_before: false, has_more_after: false }, 'latest'));
    const p = c.react(msg(10), '👍');
    expect(c.store.get().messages[1].items[0].reactions).toHaveLength(1);
    await expect(p).rejects.toBe(netErr);
    expect(c.store.get().messages[1].items[0].reactions).toEqual([]);
    c.dispose();
  });

  it('4001 상태면 재확인하고 같은 연결을 깨운다(커서 유지). 동기화 프레임 뒤 열린 채널을 다시 읽는다', async () => {
    const f = fakeTransport({
      authReverify: () => ({ ok: true }),
      messageList: () => ({ messages: [msg(10)], has_more_before: false, has_more_after: false }),
    }, { has_session: true, endpoint: true });
    const l = listeners();
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }), listen: l.listen });
    await c.start();
    c.setOpen(1, null);
    l.frame({ kind: 'sync', data: sync([channel(1)]) });
    await vi.waitFor(() => expect(c.store.get().messages[1]?.items).toHaveLength(1));
    f.log.length = 0;
    l.status({ state: 'auth_required', close_code: 4001 });
    await vi.waitFor(() => expect(f.raw.poke).toHaveBeenCalledTimes(1));
    expect(f.log).toEqual([]);
    expect(f.calls.filter((x) => x.route === 'authReverify')).toHaveLength(2);
    c.dispose();
  });

  it('4001 뒤 재확인이 실패해도 멈추지 않고 다음 auth_required에 다시 시도한다. 세션이 끝났으면 새로 로그인하고 새로 연결한다', async () => {
    let down = true;
    const sessionGone = { kind: 'http', status: 401, message: 'gone', details: { reason: 'session_expired' } };
    const f = fakeTransport({
      authReverify: () => { throw sessionGone; },
    }, { has_session: true, endpoint: true });
    const notes: string[] = [];
    const l = listeners();
    const c = new ChatController({
      userId: ME, transport: f.t, listen: l.listen, notify: (t) => notes.push(t),
      getTicket: async () => { if (down) throw new Error('오프라인'); return { ticket: 't', directory: 'd' }; },
    });
    await c.start().catch(() => {});
    f.log.length = 0;
    l.status({ state: 'auth_required', close_code: 4001 });
    await vi.waitFor(() => expect(notes).toHaveLength(1));
    l.status({ state: 'auth_required', close_code: 4001 });
    await new Promise((r) => setTimeout(r, 10));
    expect(notes).toHaveLength(1); // 같은 장애는 한 번만 알린다
    down = false;
    l.status({ state: 'auth_required', close_code: 4001 });
    await vi.waitFor(() => expect(f.log).toEqual(['login', 'connect']));
    c.dispose();
  });

  it('로그아웃은 연결을 끊고 토큰을 지우고 상태를 비운다', async () => {
    const f = fakeTransport();
    const l = listeners();
    const c = new ChatController({ userId: ME, transport: f.t, getTicket: async () => ({ ticket: 't', directory: 'd' }), listen: l.listen });
    await c.start();
    l.frame({ kind: 'sync', data: sync([channel(1)]) });
    await c.signOut();
    expect(f.log.slice(-2)).toEqual(['disconnect', 'logout']);
    expect(c.store.get().synced).toBe(false);
  });
});
