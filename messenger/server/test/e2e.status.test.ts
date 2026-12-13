// e2e: 자리 비움·방해 금지·한 줄 상태 — 바꾸기, 만료, 자동 자리 비움, 옛 앱, 전화 걸기 안내
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { TestServer, U, WsClient } from './helpers';
import { WS_LIMITS } from '../src/realtime/hub';
import { setVoiceFetch } from '../src/services/voice';

let s: TestServer;
const tok: Record<string, string> = {};
const MIN = 60_000;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-status-'));
  writeFileSync(join(dir, 'livekit-secret'), 'voice-secret-0123456789abcdef0123456789abcdef');
  s = await TestServer.start({ dir, config: { voice: { api_key: 'APIfolio', api_secret_file: join(dir, 'livekit-secret') } } });
  setVoiceFetch(async () => new Response('{}'));
  for (const k of ['admin', 'editor', 'viewer', 'editor2', 'ai'] as const) tok[k] = (await s.login(U[k], k === 'ai' ? { kind: 'cli', version: '0.6.0', agent: 'claude' } : undefined)).token;
});
afterAll(async () => {
  setVoiceFetch(null);
  await s.stop();
});
beforeEach(async () => {
  for (const k of ['editor', 'viewer', 'editor2']) await set(k, {});
});

const set = (who: string, body: Record<string, unknown>, requestId?: string) => s.call('statusSet', { token: tok[who], body, requestId });
const list = async (who = 'viewer') => P.StatusListResponse.parse((await s.call('statusList', { token: tok[who] })).body).statuses;
const at = (ms: number) => new Date(s.clock.now() + ms).toISOString();
const tick = () => s.app.hub.tickNow();
async function live(who: string, kind: 'app' | 'cli' = 'app') {
  const sync = P.SyncResponse.parse((await s.call('sync', { token: tok[who] })).body);
  const ws = await WsClient.connect(s.port);
  ws.hello(tok[who]!, { epoch: sync.epoch, last_event_id: sync.sync_event_id }, kind);
  await ws.waitFor((f) => f.t === 'user.status' && f.d.full);
  return ws;
}
const about = (user: string, pred: (x: P.PresenceStatus) => boolean) => (f: any) => f.t === 'user.status' && !f.d.full && f.d.statuses.some((x: P.PresenceStatus) => x.user_id === user && pred(x));

describe('status', () => {
  it('everyone sees a status, others hear about the change, and only the owner can set it', async () => {
    const ws = await live('viewer');
    const until = at(60 * MIN);
    const r = await set('editor', { mode: 'dnd', text: ' 기획서\n마감 중 ', expires_at: until });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(P.StatusSetResponse.parse(r.body)).toMatchObject({ status: { user_id: U.editor, mode: 'dnd', text: '기획서 마감 중', expires_at: until }, duplicate: false });
    P.ServerFrame.parse(await ws.waitFor(about(U.editor, (x) => x.mode === 'dnd')));
    expect(await list()).toMatchObject([{ user_id: U.editor, mode: 'dnd' }]);
    const sync = P.SyncResponse.parse((await s.call('sync', { token: tok.editor2 })).body);
    expect(sync.user_statuses).toMatchObject([{ user_id: U.editor, text: '기획서 마감 중' }]);
    // 늦게 붙은 사람도 접속 직후 전체를 받는다
    const late = await live('editor2');
    expect(late.frames.find((f) => f.t === 'user.status').d).toMatchObject({ full: true, statuses: [{ user_id: U.editor }] });
    // 남의 ID를 넣어도 내 상태만 바뀐다
    await set('viewer', { user_id: U.editor, mode: 'away' });
    expect(await list()).toMatchObject([{ user_id: U.viewer, mode: 'away' }, { user_id: U.editor, mode: 'dnd' }]);
    ws.close();
    late.close();
  });

  it('validates input, needs a session, and replays the same request', async () => {
    expect((await set('editor', { mode: 'busy' })).status).toBe(422);
    expect((await set('editor', { text: '가'.repeat(81) })).status).toBe(422);
    expect((await set('editor', { mode: 'dnd', expires_at: at(-1000) })).status).toBe(422);
    expect((await s.call('statusList')).status).toBe(401);
    expect((await s.call('statusSet', { body: { mode: 'dnd' } })).status).toBe(401);
    const rid = crypto.randomUUID();
    expect((await set('editor', { mode: 'away' }, rid)).body.duplicate).toBe(false);
    expect((await set('editor', { mode: 'away' }, rid)).body).toMatchObject({ duplicate: true, status: { mode: 'away' } });
    expect((await set('editor', {})).body.status).toMatchObject({ mode: 'auto', text: '' });
    expect(await list()).toEqual([]);
    expect(s.ctx.db.all('select * from user_status')).toEqual([]);
  });

  it('AI accounts need chat.write', async () => {
    expect((await set('ai', { text: '회의록 정리 중' })).status).toBe(200);
    await set('ai', {});
    s.members = s.members.map((m) => (m.id === U.ai ? { ...m, chat_caps: [] } : m));
    await s.login(U.viewer);
    expect((await set('ai', { text: 'x' })).status).toBe(403);
  });

  it('expires on read at once and tells everyone on the next tick', async () => {
    const ws = await live('viewer');
    await set('editor', { mode: 'dnd', text: '집중', expires_at: at(30 * MIN) });
    s.clock.advance(30 * MIN);
    expect(await list()).toEqual([]);
    tick();
    await ws.waitFor(about(U.editor, (x) => x.mode === 'auto' && x.text === '' && x.expires_at === null));
    expect(s.ctx.db.all('select * from user_status')).toEqual([]);
    ws.close();
  });

  it('marks people idle without input, back on input, and leaves apps that never report activity alone', async () => {
    const me = await live('editor');
    const other = await live('viewer'); // 활동 신호를 보내지 않는 옛 앱
    const pulse = async (ws: WsClient, o = {}) => { ws.send({ t: 'activity', ...o }); await ws.settle(60); };
    await pulse(me);
    s.clock.advance(WS_LIMITS.idleMs - 1000);
    tick();
    expect(await list()).toEqual([]);
    s.clock.advance(2000);
    tick();
    await other.waitFor(about(U.editor, (x) => x.idle));
    expect(await list()).toEqual([{ user_id: U.editor, mode: 'auto', text: '', expires_at: null, idle: true }]);
    // 다른 PC에서 쓰고 있으면 자리 비움이 아니다
    const second = await live('editor');
    await pulse(second, { idle_ms: 1000 });
    await other.waitFor(about(U.editor, (x) => !x.idle));
    expect(await list()).toEqual([]);
    // 비어 있던 PC가 다시 붙은 경우: 마지막 입력이 오래됐다고 알리면 바로 자리 비움
    second.close();
    await second.settle();
    other.frames.length = 0;
    await pulse(me, { idle_ms: WS_LIMITS.idleMs + 5000 });
    await other.waitFor(about(U.editor, (x) => x.idle));
    me.close();
    other.close();
  });

  it('old presence frames stay the same', async () => {
    const ws = await live('viewer');
    const me = await live('editor2');
    const f = await ws.waitFor((x) => x.t === 'presence.changed' && x.d.user_id === U.editor2);
    expect(f.d).toEqual({ user_id: U.editor2, status: 'online' });
    await set('editor2', { mode: 'dnd' });
    await ws.waitFor(about(U.editor2, (x) => x.mode === 'dnd'));
    expect(ws.frames.filter((x) => x.t === 'presence.changed' && x.d.user_id === U.editor2)).toHaveLength(1);
    ws.close();
    me.close();
  });
});

describe('calls and do not disturb', () => {
  const dm = async (...to: string[]) => (await s.call('dmOpen', { token: tok.editor, body: { user_ids: to } })).body.channel.id as number;
  const start = (id: number, body?: unknown) => s.call('callStart', { token: tok.editor, params: { channel_id: id }, body });
  const end = (id: number) => s.call('callEnd', { token: tok.editor, params: { channel_id: id } });

  it('tells the caller first and only rings through with force', async () => {
    const id = await dm(U.viewer);
    const until = at(60 * MIN);
    await set('viewer', { mode: 'dnd', expires_at: until });
    const r = await start(id);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ message: '이열람님이 방해 금지 중입니다.', details: { reason: 'callee_dnd', user_ids: [U.viewer], until } });
    const f = await start(id, { force: true });
    expect(P.CallResponse.parse(f.body).call).toMatchObject({ state: 'ringing', dnd_ids: [U.viewer] });
    await end(id);
    // 자리 비움이나 만료된 방해 금지는 막지 않는다
    await set('viewer', { mode: 'away' });
    expect((await start(id)).body.call).toMatchObject({ dnd_ids: [] });
    await end(id);
  });

  it('a group call rings the others and lists who is in do not disturb', async () => {
    const id = await dm(U.viewer, U.editor2);
    await set('viewer', { mode: 'dnd' });
    const r = await start(id);
    expect(r.body.call).toMatchObject({ dnd_ids: [U.viewer], invited_ids: [U.viewer, U.editor2].sort() });
    await end(id);
    await set('editor2', { mode: 'dnd', expires_at: at(MIN) });
    const all = await start(id);
    expect(all.body).toMatchObject({ message: '받을 사람이 모두 방해 금지 중입니다.', details: { until: null } });
  });
});
