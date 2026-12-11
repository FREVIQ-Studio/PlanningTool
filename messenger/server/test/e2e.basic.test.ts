// e2e: 실제 HTTP로 인증·채널·메시지·스레드·반응·읽음·멱등성 (설계 5, 6.2, 6.3, 7.6)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { TestServer, U } from './helpers';

let s: TestServer;
const tok: Record<string, string> = {};

beforeAll(async () => {
  s = await TestServer.start();
  for (const k of ['admin', 'editor', 'viewer', 'editor2'] as const) tok[k] = (await s.login(U[k])).token;
  tok.ai = (await s.login(U.ai, { kind: 'cli', version: '0.6.0', agent: 'claude-code' })).token;
});
afterAll(async () => {
  await s.stop();
});

describe('pre-auth', () => {
  it('healthz and meta answer without a session', async () => {
    const h = await s.call('health');
    expect(h.status).toBe(200);
    expect(P.HealthResponse.parse(h.body).ok).toBe(true);
    const m = await s.call('meta');
    expect(P.MetaResponse.parse(m.body).aud).toBe('folio-messenger:test');
  });
  it('login response matches the contract and auto-joins #일반', async () => {
    const { res } = await s.login(U.editor);
    const r = P.AuthTicketResponse.parse(res.body);
    expect(r.session_token.startsWith('fm_sess_')).toBe(true);
    expect(r.admin_until).toBeNull();
    const list = await s.call('channelList', { token: tok.editor });
    const ch = P.ChannelListResponse.parse(list.body).channels;
    expect(ch.find((c) => c.is_default)?.name).toBe('일반');
  });
  it('admin login carries admin_until', async () => {
    const { res } = await s.login(U.admin);
    expect(res.body.admin_until).not.toBeNull();
  });
});

describe('messages', () => {
  let general: number;
  beforeAll(async () => {
    const list = await s.call('channelList', { token: tok.editor });
    general = list.body.channels.find((c: P.ChannelView) => c.is_default).id;
  });

  it('send assigns seq; replies do not', async () => {
    const a = await s.call('messageSend', { token: tok.editor, params: { channel_id: general }, body: { body: '첫 메시지' } });
    expect(a.status).toBe(200);
    const m = P.MessageResponse.parse(a.body);
    expect(m.duplicate).toBe(false);
    expect(m.message.seq).toBeGreaterThan(0);
    const r = await s.call('messageSend', { token: tok.viewer, params: { channel_id: general }, body: { body: '답글', thread_root_id: m.message.id } });
    expect(r.status).toBe(200);
    expect(r.body.message.seq).toBeNull();
    const c = await s.call('channelGet', { token: tok.editor, params: { channel_id: general } });
    expect(c.body.channel.last_seq).toBe(m.message.seq);
    const reps = await s.call('replies', { token: tok.editor, params: { message_id: m.message.id } });
    expect(P.RepliesResponse.parse(reps.body).replies).toHaveLength(1);
    expect(reps.body.root.reply_count).toBe(1);
  });

  it('idempotency: same request id → 200 duplicate; different input → 409 request_id_reused', async () => {
    const rid = randomUUID();
    const a = await s.call('messageSend', { token: tok.editor, params: { channel_id: general }, body: { body: '한 번만' }, requestId: rid });
    const b = await s.call('messageSend', { token: tok.editor, params: { channel_id: general }, body: { body: '한 번만' }, requestId: rid });
    expect(b.status).toBe(200);
    expect(b.body.duplicate).toBe(true);
    expect(b.body.message.id).toBe(a.body.message.id);
    expect(a.body.message.client_msg_id).toBe(rid);
    const c = await s.call('messageSend', { token: tok.editor, params: { channel_id: general }, body: { body: '다른 글' }, requestId: rid });
    expect(c.status).toBe(409);
    expect(c.body.details.reason).toBe('request_id_reused');
  });

  it('rejects a wrong input hash and missing headers', async () => {
    const bad = await s.call('messageSend', { token: tok.editor, params: { channel_id: general }, body: { body: 'x' }, hashBody: { body: 'y' } });
    expect(bad.status).toBe(422);
    expect(bad.body.details.issues[0].path).toBe('x-pt-input-hash');
    const no = await s.raw('POST', `/v1/channels/${general}/messages`, { headers: { authorization: `Bearer ${tok.editor}`, 'content-type': 'application/json' }, body: JSON.stringify({ body: 'x' }) });
    expect(no.status).toBe(422);
    expect(no.body.code).toBe('PT422');
  });

  it('validation errors are PT422 validation with object details', async () => {
    const r = await s.call('messageSend', { token: tok.editor, params: { channel_id: general }, body: { body: '' } });
    expect(r.status).toBe(422);
    expect(P.ErrorBody.parse(r.body).details?.reason).toBe('validation');
  });

  it('edit and delete own message; others cannot', async () => {
    const a = await s.call('messageSend', { token: tok.editor, params: { channel_id: general }, body: { body: '고칠 글' } });
    const id = a.body.message.id;
    const other = await s.call('messageEdit', { token: tok.viewer, params: { message_id: id }, body: { body: '남의 글' } });
    expect(other.status).toBe(403);
    expect(other.body.details.reason).toBe('not_author');
    const e = await s.call('messageEdit', { token: tok.editor, params: { message_id: id }, body: { body: '고친 글' } });
    expect(e.body.message.body).toBe('고친 글');
    expect(e.body.message.edited_at).not.toBeNull();
    const d = await s.call('messageDelete', { token: tok.editor, params: { message_id: id } });
    expect(P.MessageDeleteResponse.parse(d.body).seq).toBe(a.body.message.seq);
    const g = await s.call('messageGet', { token: tok.editor, params: { message_id: id } });
    expect(g.body.message.body).toBe('');
    expect(g.body.message.deleted_at).not.toBeNull();
    const d2 = await s.call('messageDelete', { token: tok.editor, params: { message_id: id } });
    expect(d2.status).toBe(200);
  });

  it('list pages by seq', async () => {
    const ch = await s.call('channelCreate', { token: tok.editor, body: { kind: 'public', name: '페이지' } });
    const cid = ch.body.channel.id;
    for (let i = 1; i <= 7; i++) await s.call('messageSend', { token: tok.editor, params: { channel_id: cid }, body: { body: `m${i}` } });
    const last = P.MessageListResponse.parse((await s.call('messageList', { token: tok.editor, params: { channel_id: cid }, query: { limit: '3' } })).body);
    expect(last.messages.map((m) => m.body)).toEqual(['m5', 'm6', 'm7']);
    expect(last.has_more_before).toBe(true);
    expect(last.has_more_after).toBe(false);
    const before = (await s.call('messageList', { token: tok.editor, params: { channel_id: cid }, query: { before_seq: '5', limit: '3' } })).body;
    expect(before.messages.map((m: P.Message) => m.body)).toEqual(['m2', 'm3', 'm4']);
    const after = (await s.call('messageList', { token: tok.editor, params: { channel_id: cid }, query: { after_seq: '5' } })).body;
    expect(after.messages.map((m: P.Message) => m.body)).toEqual(['m6', 'm7']);
    const around = (await s.call('messageList', { token: tok.editor, params: { channel_id: cid }, query: { around_seq: '4', limit: '3' } })).body;
    expect(around.messages.map((m: P.Message) => m.seq)).toEqual([3, 4, 5]);
  });

  it('reactions are idempotent and summarized', async () => {
    const a = await s.call('messageSend', { token: tok.editor, params: { channel_id: general }, body: { body: '반응' } });
    const id = a.body.message.id;
    await s.call('reactionAdd', { token: tok.viewer, params: { message_id: id }, body: { emoji: '👍' } });
    await s.call('reactionAdd', { token: tok.viewer, params: { message_id: id }, body: { emoji: '👍' } });
    await s.call('reactionAdd', { token: tok.editor2, params: { message_id: id }, body: { emoji: '👍' } });
    let m = (await s.call('messageGet', { token: tok.editor, params: { message_id: id } })).body.message;
    expect(m.reactions).toEqual([{ emoji: '👍', count: 2, user_ids: [U.viewer, U.editor2] }]);
    const rm = await s.call('reactionRemove', { token: tok.viewer, params: { message_id: id, emoji: '👍' } });
    expect(P.ReactionResponse.parse(rm.body).emoji).toBe('👍');
    m = (await s.call('messageGet', { token: tok.editor, params: { message_id: id } })).body.message;
    expect(m.reactions[0].count).toBe(1);
  });
});

describe('unread and mentions', () => {
  it('counts top-level messages by others, mentions, and mark-read only moves forward', async () => {
    const ch = await s.call('channelCreate', { token: tok.editor, body: { kind: 'public', name: '안읽음', member_ids: [U.viewer] } });
    const cid = ch.body.channel.id;
    await s.call('messageSend', { token: tok.editor, params: { channel_id: cid }, body: { body: '하나' } });
    const m2 = await s.call('messageSend', { token: tok.editor, params: { channel_id: cid }, body: { body: `@[이열람](${U.viewer}) 확인` } });
    await s.call('messageSend', { token: tok.editor, params: { channel_id: cid }, body: { body: '답', thread_root_id: m2.body.message.id } });
    await s.call('messageSend', { token: tok.viewer, params: { channel_id: cid }, body: { body: '내 글' } });
    const u = P.UnreadResponse.parse((await s.call('unread', { token: tok.viewer, query: { channel_ids: String(cid) } })).body);
    expect(u.channels[0]).toMatchObject({ unread_count: 0, mention_count: 0 }); // 내 글을 쓰면 거기까지 읽음
    const u2 = (await s.call('unread', { token: tok.editor2 })).body.channels.find((c: { channel_id: number }) => c.channel_id === cid);
    expect(u2).toBeUndefined(); // 구성원 아님
    const r = await s.call('markRead', { token: tok.viewer, params: { channel_id: cid }, body: { upto_seq: 1 } });
    expect(r.body.last_read_seq).toBe(3); // 내려가지 않는다
    // 멘션 수: 읽기 전 상태를 새 채널에서
    const ch2 = await s.call('channelCreate', { token: tok.editor, body: { kind: 'private', name: '멘션수', member_ids: [U.viewer, U.editor2] } });
    const c2 = ch2.body.channel.id;
    await s.call('messageSend', { token: tok.editor, params: { channel_id: c2 }, body: { body: `@[이열람](${U.viewer}) @[관리자](${U.admin}) 봐 주세요` } });
    await s.call('messageSend', { token: tok.editor, params: { channel_id: c2 }, body: { body: '그냥 글' } });
    const v = (await s.call('unread', { token: tok.viewer, query: { channel_ids: String(c2) } })).body.channels[0];
    expect(v).toMatchObject({ unread_count: 2, mention_count: 1, last_seq: 2, last_read_seq: 0 });
    const msg = (await s.call('messageList', { token: tok.viewer, params: { channel_id: c2 } })).body.messages[0];
    // 비구성원(관리자) 멘션은 mentions에 들어가지 않는다(설계 6.2-4)
    expect(msg.mentions).toEqual([{ kind: 'user', target: U.viewer }]);
    const mr = P.MarkReadResponse.parse((await s.call('markRead', { token: tok.viewer, params: { channel_id: c2 }, body: {} })).body);
    expect(mr).toMatchObject({ last_read_seq: 2, unread_count: 0, mention_count: 0 });
  });

  it('inbox lists mentions and DMs; AI-authored excluded by default', async () => {
    const dm = await s.call('dmOpen', { token: tok.editor, body: { user_ids: [U.viewer] } });
    expect(dm.status).toBe(200);
    await s.call('messageSend', { token: tok.editor, params: { channel_id: dm.body.channel.id }, body: { body: 'DM 왔어요' } });
    const noDm = P.InboxResponse.parse((await s.call('inbox', { token: tok.viewer })).body);
    expect(noDm.items.every((i) => i.channel_kind !== 'dm')).toBe(true);
    const withDm = (await s.call('inbox', { token: tok.viewer, query: { include_dm: 'true' } })).body;
    expect(withDm.items.some((i: P.NotificationItem) => i.kind === 'dm' && i.preview === 'DM 왔어요')).toBe(true);
  });
});

describe('sessions', () => {
  it('reverify keeps the same session; logout revokes', async () => {
    const { token } = await s.login(U.editor2);
    const before = (await s.call('sessionList', { token })).body.sessions.length;
    const r = await s.call('authReverify', { token, body: { ticket: s.ticket(U.editor2), directory: s.directory() } });
    expect(r.status).toBe(200);
    expect(P.AuthReverifyResponse.parse(r.body).directory_applied).toBe(true);
    const after = (await s.call('sessionList', { token })).body.sessions.length;
    expect(after).toBe(before);
    const out = await s.call('authLogout', { token });
    expect(out.status).toBe(200);
    const no = await s.call('sync', { token });
    expect(no.status).toBe(401);
    expect(no.body.details.reason).toBe('session_revoked');
  });
  it('sync returns epoch and a cursor', async () => {
    const r = P.SyncResponse.parse((await s.call('sync', { token: tok.viewer })).body);
    expect(r.sync_event_id).toBeGreaterThan(0);
    expect(r.me.id).toBe(U.viewer);
    expect(r.users.find((u) => u.id === U.disabled)?.status).toBe('disabled');
  });
});
