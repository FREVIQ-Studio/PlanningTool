// e2e: 채널 초대 수락과 채널 순서 (서버 0.3.0)
// - 공개 채널을 만들면 팀원 모두가 '초대됨'으로 본다(sync.invites, channel.invited). 알림·안 읽은 수는 없다.
// - 참여(join)해야 구성원이 되고, 거절하면 목록에서 빠진다. 나간 사람에게는 다시 뜨지 않는다.
// - 나중에 들어온 팀원도 invite_all 채널을 초대로 본다.
// - 채널 순서는 사용자마다 서버에 두고 내 다른 기기에 channel_order.updated를 보낸다.
import { afterEach, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { TestServer, U, WsClient, defaultMembers, member } from './helpers';

let s: TestServer;
afterEach(async () => {
  await s?.stop();
});

const sync = async (token: string) => P.SyncResponse.parse((await s.call('sync', { token })).body);

async function live(token: string) {
  const sy = await sync(token);
  const ws = await WsClient.connect(s.port);
  ws.hello(token, { epoch: sy.epoch, last_event_id: sy.sync_event_id });
  await ws.waitFor((f) => f.t === 'ready');
  return ws;
}

describe('channel invites', () => {
  it('a new public channel shows as invited to everyone, with no notification or unread', async () => {
    s = await TestServer.start();
    const ed = (await s.login(U.editor)).token;
    const vw = (await s.login(U.viewer)).token;
    const ws = await live(vw);
    const r = await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '전투-기획' } });
    expect(r.status).toBe(200);
    const cid = r.body.channel.id as number;
    expect(r.body.channel.invite).toBeNull(); // 만든 사람은 구성원

    const ev = await ws.waitFor((f) => f.t === 'channel.invited');
    expect(ev.d.channel).toMatchObject({ id: cid, me: null, invite: { invited_by: U.editor } });
    expect(ws.events().some((e) => e.t === 'notification')).toBe(false);

    const before = await sync(vw);
    expect(before.channels.map((c) => c.id)).not.toContain(cid);
    expect(before.invites.map((c) => c.id)).toEqual([cid]);

    // 참여 전 메시지: 알림도 이벤트도 받지 않는다
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: `@[뷰어](${U.viewer}) 안녕` } });
    await ws.settle();
    expect(ws.events().some((e) => e.t === 'message.created' || e.t === 'notification')).toBe(false);
    expect((await s.call('inbox', { token: vw })).body.items ?? []).toHaveLength(0);

    // 참여하면 구성원이 되고 초대는 사라진다
    const j = await s.call('channelJoin', { token: vw, params: { channel_id: cid } });
    expect(j.body.channel.me).not.toBeNull();
    expect(j.body.channel.invite).toBeNull();
    const after = await sync(vw);
    expect(after.channels.map((c) => c.id)).toContain(cid);
    expect(after.invites).toHaveLength(0);

    // 나가면 다시 초대로 뜨지 않는다
    await s.call('channelLeave', { token: vw, params: { channel_id: cid } });
    expect((await sync(vw)).invites).toHaveLength(0);
    ws.close();
  });

  it('declining hides the invite and tells my other devices; join later still works', async () => {
    s = await TestServer.start();
    const ed = (await s.login(U.editor)).token;
    const vw = (await s.login(U.viewer)).token;
    const cid = (await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '공지' } })).body.channel.id as number;
    const ws = await live(vw);
    const d = await s.call('channelDecline', { token: vw, params: { channel_id: cid } });
    expect(d.status).toBe(200);
    expect(d.body.channel_id).toBe(cid);
    const ev = await ws.waitFor((f) => f.t === 'channel.uninvited');
    expect(ev.d.channel_id).toBe(cid);
    expect((await sync(vw)).invites).toHaveLength(0);
    expect((await s.call('channelGet', { token: vw, params: { channel_id: cid } })).body.channel.invite).toBeNull();
    // 찾아보기에서 참여할 수 있다
    expect((await s.call('channelJoin', { token: vw, params: { channel_id: cid } })).body.channel.me).not.toBeNull();
    // 구성원은 거절할 것이 없다
    expect((await s.call('channelDecline', { token: vw, params: { channel_id: cid } })).body.details.reason).toBe('already_member');
    ws.close();
  });

  it('a private channel cannot be declined by a stranger (404)', async () => {
    s = await TestServer.start();
    const ed = (await s.login(U.editor)).token;
    const vw = (await s.login(U.viewer)).token;
    const cid = (await s.call('channelCreate', { token: ed, body: { kind: 'private', name: '비밀' } })).body.channel.id as number;
    expect((await s.call('channelDecline', { token: vw, params: { channel_id: cid } })).status).toBe(404);
    expect((await sync(vw)).invites).toHaveLength(0);
  });

  it('invite: selected invites only the chosen people', async () => {
    s = await TestServer.start();
    const ed = (await s.login(U.editor)).token;
    const vw = (await s.login(U.viewer)).token;
    const e2 = (await s.login(U.editor2)).token;
    const cid = (await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '소수', invite: 'selected', invite_ids: [U.viewer] } })).body.channel.id as number;
    expect((await sync(vw)).invites.map((c) => c.id)).toEqual([cid]);
    expect((await sync(e2)).invites).toHaveLength(0);
    // 초대받지 않은 사람도 공개 채널이라 찾아보기로 참여할 수 있다
    expect((await s.call('channelJoin', { token: e2, params: { channel_id: cid } })).status).toBe(200);
  });

  it('a teammate who signs in later sees existing invite-all channels as invited', async () => {
    const LATE = 'b0000000-0000-4000-8000-0000000000f1';
    s = await TestServer.start({ members: [...defaultMembers(), member(LATE, { display_name: '늦게온사람', role: 'editor' })] });
    const ed = (await s.login(U.editor)).token;
    const cid = (await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '예전채널' } })).body.channel.id as number;
    const late = (await s.login(LATE)).token;
    const sy = await sync(late);
    expect(sy.invites.map((c) => c.id)).toEqual([cid]);
    expect(sy.channels.find((c) => c.is_default)).toBeTruthy(); // 기본 채널은 바로 들어가 있다
    expect(sy.invites.some((c) => c.is_default)).toBe(false);
  });

  it('archived channels are not invites', async () => {
    s = await TestServer.start();
    const ed = (await s.login(U.editor)).token;
    const vw = (await s.login(U.viewer)).token;
    const cid = (await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '보관' } })).body.channel.id as number;
    await s.call('channelArchive', { token: ed, params: { channel_id: cid } });
    expect((await sync(vw)).invites).toHaveLength(0);
  });
});

describe('channel order', () => {
  it('is stored per user on the server and sent to my other devices', async () => {
    s = await TestServer.start();
    const ed = (await s.login(U.editor)).token;
    const vw = (await s.login(U.viewer)).token;
    expect((await sync(ed)).channel_order).toEqual([]);
    const ws = await live(ed);
    const r = await s.call('channelOrder', { token: ed, body: { channel_ids: [3, 1, 3, 2] } });
    expect(r.status).toBe(200);
    expect(r.body.channel_ids).toEqual([3, 1, 2]);
    const ev = await ws.waitFor((f) => f.t === 'channel_order.updated');
    expect(ev.d.channel_ids).toEqual([3, 1, 2]);
    expect((await sync(ed)).channel_order).toEqual([3, 1, 2]);
    expect((await sync(vw)).channel_order).toEqual([]); // 사람마다 따로
    ws.close();
  });

  it('rejects a bad body', async () => {
    s = await TestServer.start();
    const ed = (await s.login(U.editor)).token;
    expect((await s.call('channelOrder', { token: ed, body: { channel_ids: ['x'] } })).status).toBe(422);
  });
});
