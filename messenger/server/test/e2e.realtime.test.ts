// e2e: 실시간 (설계 7.2~7.5, 14 "실시간")
import { afterEach, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { TestServer, U, WsClient } from './helpers';
import { prepareRestore } from '../src/ops/maintenance';

let s: TestServer;
afterEach(async () => {
  await s?.stop();
});

async function setup() {
  s = await TestServer.start();
  const ed = (await s.login(U.editor)).token;
  const vw = (await s.login(U.viewer)).token;
  const ch = await s.call('channelCreate', { token: ed, body: { kind: 'private', name: '비밀', member_ids: [U.viewer] } });
  return { ed, vw, cid: ch.body.channel.id as number };
}

async function synced(token: string) {
  const sync = P.SyncResponse.parse((await s.call('sync', { token })).body);
  const ws = await WsClient.connect(s.port);
  ws.hello(token, { epoch: sync.epoch, last_event_id: sync.sync_event_id });
  const ready = await ws.waitFor((f) => f.t === 'ready');
  expect(ready.resumed).toBe(true);
  return { ws, sync };
}

describe('connect and resync', () => {
  it('first hello without resume → resumed:false and no events until hello again on the same socket', async () => {
    const { ed, vw, cid } = await setup();
    const ws = await WsClient.connect(s.port);
    ws.hello(vw);
    const r = P.ServerFrame.parse(await ws.waitFor((f) => f.t === 'ready'));
    expect(r).toMatchObject({ resumed: false, resync_reason: 'no_resume' });
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: '동기화 전' } });
    await ws.settle();
    expect(ws.events()).toHaveLength(0);
    const sync = P.SyncResponse.parse((await s.call('sync', { token: vw })).body);
    // 동기화 뒤 생긴 이벤트도 이어 받기로 온다
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: '동기화 뒤' } });
    ws.hello(vw, { epoch: sync.epoch, last_event_id: sync.sync_event_id });
    const ev = await ws.waitFor((f) => f.t === 'message.created');
    expect(ev.d.message.body).toBe('동기화 뒤');
    expect(ws.frames.filter((f) => f.t === 'ready').at(-1).resumed).toBe(true);
    ws.close();
  });

  it('resume replays missed events in order, then live without gaps or reordering', async () => {
    const { ed, vw, cid } = await setup();
    const { ws, sync } = await synced(vw);
    ws.close();
    for (let i = 1; i <= 5; i++) await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: `놓친 ${i}` } });
    const ws2 = await WsClient.connect(s.port);
    ws2.hello(vw, { epoch: sync.epoch, last_event_id: sync.sync_event_id });
    await ws2.waitFor((f) => f.t === 'ready');
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: '실시간' } });
    await ws2.waitFor((f) => f.t === 'message.created' && f.d.message.body === '실시간');
    const ids = ws2.events().map((e) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);
    const bodies = ws2.events().filter((e) => e.t === 'message.created').map((e) => e.d.message.body);
    expect(bodies).toEqual(['놓친 1', '놓친 2', '놓친 3', '놓친 4', '놓친 5', '실시간']);
    for (const e of ws2.events()) P.ServerEvent.parse(e);
    ws2.close();
  });

  it('epoch change (restore) forces a full resync', async () => {
    const { vw } = await setup();
    const sync = P.SyncResponse.parse((await s.call('sync', { token: vw })).body);
    await s.app.stop();
    const r = prepareRestore(s.ctx.config.paths.db);
    expect(r.epoch).not.toBe(sync.epoch);
    await s.boot(s.dir);
    // 복구는 세션을 비운다
    expect((await s.call('sync', { token: vw })).status).toBe(401);
    const vw2 = (await s.login(U.viewer)).token;
    const ws = await WsClient.connect(s.port);
    ws.hello(vw2, { epoch: sync.epoch, last_event_id: sync.sync_event_id });
    expect(await ws.waitFor((f) => f.t === 'ready')).toMatchObject({ resumed: false, resync_reason: 'epoch_mismatch' });
    const ws2 = await WsClient.connect(s.port);
    ws2.hello(vw2, { epoch: r.epoch, last_event_id: 10_000_000 });
    expect(await ws2.waitFor((f) => f.t === 'ready')).toMatchObject({ resumed: false, resync_reason: 'cursor_ahead' });
    ws.close();
    ws2.close();
  });

  it('too many missed events → too_many', async () => {
    const { vw } = await setup();
    const sync = P.SyncResponse.parse((await s.call('sync', { token: vw })).body);
    const db = s.ctx.db;
    db.tx(() => {
      for (let i = 0; i < 2001; i++) db.run("insert into events (channel_id, target_user_id, type, data, created_at) values (null, null, 'x', '{}', ?)", s.clock.now());
    });
    const ws = await WsClient.connect(s.port);
    ws.hello(vw, { epoch: sync.epoch, last_event_id: sync.sync_event_id });
    expect(await ws.waitFor((f) => f.t === 'ready')).toMatchObject({ resumed: false, resync_reason: 'too_many' });
    ws.close();
  });

  it('pruned range → too_old', async () => {
    const { ed, vw, cid } = await setup();
    const sync = P.SyncResponse.parse((await s.call('sync', { token: vw })).body);
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: 'a' } });
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: 'b' } });
    s.ctx.db.run('delete from events where id = ?', sync.sync_event_id + 1);
    const ws = await WsClient.connect(s.port);
    ws.hello(vw, { epoch: sync.epoch, last_event_id: sync.sync_event_id });
    expect(await ws.waitFor((f) => f.t === 'ready')).toMatchObject({ resumed: false, resync_reason: 'too_old' });
    ws.close();
  });
});

describe('delivery', () => {
  it('channel events go to members only; kicked/left users get member.left then nothing', async () => {
    const { ed, vw, cid } = await setup();
    const e2 = (await s.login(U.editor2)).token;
    const { ws: wv } = await synced(vw);
    const { ws: we2 } = await synced(e2);
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: '비밀 이야기' } });
    await wv.waitFor((f) => f.t === 'message.created');
    await we2.settle();
    expect(we2.events().filter((e) => e.t === 'message.created')).toHaveLength(0);
    // viewer가 나감 → member.left를 받고 그 뒤 채널 이벤트는 오지 않는다
    await s.call('channelLeave', { token: vw, params: { channel_id: cid } });
    const left = await wv.waitFor((f) => f.t === 'member.left');
    expect(left.d).toMatchObject({ channel_id: cid, user_id: U.viewer, reason: 'left' });
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: '나간 뒤' } });
    await wv.settle();
    expect(wv.events().some((e) => e.t === 'message.created' && e.d.message.body === '나간 뒤')).toBe(false);
    // 초대 → channel.created
    await s.call('channelInvite', { token: ed, params: { channel_id: cid }, body: { user_ids: [U.editor2] } });
    const created = await we2.waitFor((f) => f.t === 'channel.created');
    expect(P.ChannelCreatedEvent.parse(created).d.channel.me).not.toBeNull();
    wv.close();
    we2.close();
  });

  it('a user offline while removed gets member.left on resume and no later channel events', async () => {
    const { ed, vw, cid } = await setup();
    const sync = P.SyncResponse.parse((await s.call('sync', { token: vw })).body);
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: '있을 때' } });
    await s.call('channelLeave', { token: vw, params: { channel_id: cid } });
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: '없을 때' } });
    const ws = await WsClient.connect(s.port);
    ws.hello(vw, { epoch: sync.epoch, last_event_id: sync.sync_event_id });
    await ws.waitFor((f) => f.t === 'member.left');
    await ws.settle();
    // 재전송도 지금 구성원 기준: 나간 채널의 이벤트는 오지 않는다
    expect(ws.events().filter((e) => e.t === 'message.created')).toHaveLength(0);
    ws.close();
  });

  it('notifications: mention and DM produce notification events for the target only', async () => {
    const { ed, vw, cid } = await setup();
    const { ws } = await synced(vw);
    await s.call('messageSend', { token: ed, params: { channel_id: cid }, body: { body: `@[이열람](${U.viewer}) 봐 주세요` } });
    const n = P.NotificationEvent.parse(await ws.waitFor((f) => f.t === 'notification'));
    expect(n.d.item).toMatchObject({ kind: 'mention', author_id: U.editor, preview: '이열람 봐 주세요' });
    const dm = await s.call('dmOpen', { token: ed, body: { user_ids: [U.viewer] } });
    await ws.waitFor((f) => f.t === 'channel.created' && f.d.channel.kind === 'dm');
    await s.call('messageSend', { token: ed, params: { channel_id: dm.body.channel.id }, body: { body: '안녕' } });
    const d = await ws.waitFor((f) => f.t === 'notification' && f.d.item.kind === 'dm');
    expect(d.d.item.channel_id).toBe(dm.body.channel.id);
    ws.close();
  });

  it('presence: app connections only, with typing relayed to members', async () => {
    const { ed, vw, cid } = await setup();
    const { ws: wv } = await synced(vw);
    const { ws: we } = await synced(ed);
    await wv.waitFor((f) => f.t === 'presence.changed' && f.d.user_id === U.editor && f.d.status === 'online');
    we.send({ t: 'typing', channel_id: cid });
    const t = await wv.waitFor((f) => f.t === 'typing');
    expect(t).toMatchObject({ ch: cid, d: { user_id: U.editor } });
    const cli = (await s.login(U.editor2, { kind: 'cli', version: '0.6.0', agent: 'x' })).token;
    const wc = await WsClient.connect(s.port);
    wc.hello(cli, null, 'cli');
    await wc.waitFor((f) => f.t === 'ready');
    await wv.settle();
    expect(wv.frames.some((f) => f.t === 'presence.changed' && f.d.user_id === U.editor2)).toBe(false);
    // 처음 presence 값: 동기화 응답의 online_user_ids (CLI 연결은 접속으로 치지 않는다)
    const online = (await s.call('sync', { token: vw })).body.online_user_ids as string[];
    expect(online).toEqual(expect.arrayContaining([U.editor, U.viewer]));
    expect(online).not.toContain(U.editor2);
    wv.close();
    we.close();
    wc.close();
  });

  it('logout closes the socket; bad frames close with 4005; old protocol with 4009', async () => {
    const { vw } = await setup();
    const { ws } = await synced(vw);
    await s.call('authLogout', { token: vw });
    expect((await ws.waitClose()).code).toBe(P.WS_CLOSE.SESSION_EXPIRED);
    const vw2 = (await s.login(U.viewer)).token;
    const bad = await WsClient.connect(s.port);
    bad.send({ t: 'nope' });
    expect((await bad.waitClose()).code).toBe(P.WS_CLOSE.BAD_FRAME);
    const old = await WsClient.connect(s.port);
    old.send({ t: 'hello', v: 0, token: vw2, client: { kind: 'app', version: '0.1.0' } });
    expect((await old.waitClose()).code).toBe(P.WS_CLOSE.PROTOCOL_TOO_OLD);
    const big = await WsClient.connect(s.port);
    big.send({ t: 'hello', v: 1, token: 'x'.repeat(70 * 1024), client: { kind: 'app', version: '1' } });
    expect((await big.waitClose()).code).toBe(1009);
  });

  it('a sixth connection for one user closes the oldest', async () => {
    const { vw } = await setup();
    const socks: WsClient[] = [];
    for (let i = 0; i < 6; i++) {
      const c = await WsClient.connect(s.port, { ip: `192.0.2.${i}` });
      c.hello(vw);
      await c.waitFor((f) => f.t === 'ready');
      socks.push(c);
    }
    expect((await socks[0]!.waitClose()).code).toBe(P.WS_CLOSE.TOO_MANY_CONNECTIONS);
    expect(socks[5]!.closed).toBeNull();
    socks.forEach((c) => c.close());
  });

  it('heartbeat: two missed pongs close the connection; reverify deadline closes with 4001', async () => {
    const { vw } = await setup();
    const { ws } = await synced(vw);
    s.app.hub.tickNow();
    await ws.waitFor((f) => f.t === 'ping');
    ws.send({ t: 'pong' });
    await ws.settle(50);
    s.app.hub.tickNow();
    s.app.hub.tickNow();
    s.app.hub.tickNow();
    expect((await ws.waitClose()).code).toBe(1001);
    const { ws: w2 } = await synced(vw);
    s.clock.advance(2 * 3600_000 + 1000);
    s.app.hub.tickNow();
    expect((await w2.waitClose()).code).toBe(P.WS_CLOSE.SESSION_EXPIRED);
  });

  it('restart sends 1012', async () => {
    const { vw } = await setup();
    const { ws } = await synced(vw);
    await s.restart();
    expect((await ws.waitClose()).code).toBe(P.WS_CLOSE.SERVER_RESTART);
  });
});
