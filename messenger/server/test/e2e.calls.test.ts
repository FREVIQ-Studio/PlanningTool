// e2e: DM 통화 신호(0.7.1) — 걸기·받기·거절·끊기·부재중 기록·DM 음성 입장
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { sleep, TestServer, U, WsClient } from './helpers';
import { setCallTimers } from '../src/services/calls';
import { setVoiceFetch, signJwt, verifyJwt, VOICE_WEBHOOK_PATH } from '../src/services/voice';

const KEY = 'APIfolio';
const SECRET = 'voice-secret-0123456789abcdef0123456789abcdef';

let s: TestServer;
const tok: Record<string, string> = {};

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-call-'));
  writeFileSync(join(dir, 'livekit-secret'), SECRET);
  s = await TestServer.start({ dir, config: { voice: { api_key: KEY, api_secret_file: join(dir, 'livekit-secret') } } });
  for (const k of ['admin', 'editor', 'viewer', 'editor2', 'ai'] as const) tok[k] = (await s.login(U[k], k === 'ai' ? { kind: 'cli', version: '0.6.0', agent: 'claude' } : undefined)).token;
  setVoiceFetch(async () => new Response('{}'));
  setCallTimers({ ringMs: 1500, emptyMs: 1500 });
});
afterAll(async () => {
  setVoiceFetch(null);
  setCallTimers({ ringMs: 45_000, emptyMs: 60_000 });
  await s.stop();
});

function hook(event: Record<string, unknown>) {
  const body = Buffer.from(JSON.stringify(event));
  const now = Math.floor(s.ctx.clock.now() / 1000);
  const jwt = signJwt({ iss: KEY, nbf: now, exp: now + 300, sha256: createHash('sha256').update(body).digest('base64') }, SECRET);
  return s.raw('POST', VOICE_WEBHOOK_PATH, { headers: { authorization: jwt, 'content-type': 'application/webhook+json' }, body, secret: null });
}
const joined = (ch: number, who: string) => hook({ event: 'participant_joined', room: { name: `ch-${ch}` }, participant: { identity: who } });
const left = (ch: number, who: string) => hook({ event: 'participant_left', room: { name: `ch-${ch}` }, participant: { identity: who } });

async function dm(from: keyof typeof tok, ...to: string[]) {
  const r = await s.call('dmOpen', { token: tok[from], body: { user_ids: to } });
  expect(r.status).toBe(200);
  return r.body.channel.id as number;
}

async function live(who: keyof typeof tok) {
  const sync = P.SyncResponse.parse((await s.call('sync', { token: tok[who] })).body);
  const ws = await WsClient.connect(s.port);
  ws.hello(tok[who], { epoch: sync.epoch, last_event_id: sync.sync_event_id });
  await ws.waitFor((f) => f.t === 'ready');
  return ws;
}

const call = (name: 'callStart' | 'callAnswer' | 'callDecline' | 'callEnd', who: keyof typeof tok, id: number) =>
  s.call(name, { token: tok[who], params: { channel_id: id } });

async function lastMessage(who: keyof typeof tok, id: number) {
  const r = await s.call('messageList', { token: tok[who], params: { channel_id: id }, query: { limit: '1' } });
  return r.body.messages.at(-1);
}

describe('dm calls', () => {
  it('rings the other side, connects on answer and records the call when one side hangs up', async () => {
    const id = await dm('editor', U.viewer);
    const ws = await live('viewer');
    // 통화 전에는 DM 음성 입장 토큰을 주지 않는다
    const early = await s.call('voiceJoin', { token: tok.editor, params: { channel_id: id } });
    expect(early.status).toBe(422);
    expect(early.body.details.reason).toBe('no_call');

    const r = await call('callStart', 'editor', id);
    expect(r.status).toBe(200);
    const started = P.CallResponse.parse(r.body).call!;
    expect(started).toMatchObject({ channel_id: id, caller_id: U.editor, state: 'ringing', invited_ids: [U.viewer], declined_ids: [], answered_at: null });
    const ring = P.ServerFrame.parse(await ws.waitFor((f) => f.t === 'call.state' && f.ch === id));
    expect(ring).toMatchObject({ d: { channel_id: id, call: { id: started.id, state: 'ringing' }, reason: null } });
    // 다시 걸어도 같은 통화
    expect((await call('callStart', 'editor', id)).body.call.id).toBe(started.id);

    // 통화 중에는 마이크만 쓰는 같은 형식의 입장 토큰을 준다
    const vj = await s.call('voiceJoin', { token: tok.editor, params: { channel_id: id } });
    expect(vj.status).toBe(200);
    expect(verifyJwt(vj.body.token, SECRET, Math.floor(s.ctx.clock.now() / 1000))).toMatchObject({ sub: U.editor, video: { room: `ch-${id}` } });
    await joined(id, U.editor);

    const a = await call('callAnswer', 'viewer', id);
    expect(a.body.call).toMatchObject({ state: 'active' });
    expect(a.body.call.answered_at).not.toBeNull();
    await ws.waitFor((f) => f.t === 'call.state' && f.d.call?.state === 'active');
    await joined(id, U.viewer);
    expect((await s.call('channelGet', { token: tok.viewer, params: { channel_id: id } })).body.channel.voice_user_ids).toEqual([U.editor, U.viewer].sort());

    // 1:1 통화는 한 사람이 나가면 끝난다
    await left(id, U.viewer);
    const end = await ws.waitFor((f) => f.t === 'call.state' && f.d.call === null);
    expect(end.d.reason).toBe('ended');
    const rec = await lastMessage('viewer', id);
    expect(rec).toMatchObject({ kind: 'system', user_id: U.editor });
    expect(rec.body).toMatch(/^📞 통화 종료 · /);
    // 끝난 통화 기록은 안 읽음으로 남기지 않는다
    expect((await s.call('channelGet', { token: tok.viewer, params: { channel_id: id } })).body.channel.me.unread_count).toBe(0);
    await left(id, U.editor);
    ws.close();
  });

  it('leaves a missed call with an unread record and a dm notification when nobody answers', async () => {
    const id = await dm('admin', U.viewer);
    const ws = await live('viewer');
    await call('callStart', 'admin', id);
    const end = await ws.waitFor((f) => f.t === 'call.state' && f.d.call === null, 5000);
    expect(end.d.reason).toBe('missed');
    const note = await ws.waitFor((f) => f.t === 'notification' && f.ch === id);
    expect(note.d.item).toMatchObject({ kind: 'dm', author_id: U.admin });
    expect(note.d.item.preview).toContain('부재중 통화');
    expect((await s.call('channelGet', { token: tok.viewer, params: { channel_id: id } })).body.channel.me.unread_count).toBe(1);
    expect((await call('callAnswer', 'viewer', id)).body.details.reason).toBe('call_not_found');
    ws.close();
  });

  it('ends on decline or when the caller cancels', async () => {
    const id = await dm('editor2', U.viewer);
    const ws = await live('editor2');
    await call('callStart', 'editor2', id);
    expect((await call('callDecline', 'viewer', id)).body.call).toBeNull();
    expect((await ws.waitFor((f) => f.t === 'call.state' && f.d.call === null)).d.reason).toBe('declined');
    expect((await lastMessage('editor2', id)).body).toContain('거절');

    await call('callStart', 'editor2', id);
    expect((await call('callEnd', 'editor2', id)).body.call).toBeNull();
    expect((await ws.waitFor((f) => f.t === 'call.state' && f.d.call === null && f.d.reason === 'canceled')).d.reason).toBe('canceled');
    expect((await lastMessage('viewer', id)).body).toContain('부재중 통화');
    ws.close();
  });

  it('keeps a group call going until everyone has declined or left, and sends live calls on connect', async () => {
    const id = await dm('editor', U.viewer, U.editor2);
    await call('callStart', 'editor', id);
    // 나중에 붙은 사람도 진행 중인 통화를 받는다
    const ws = await live('editor2');
    const snap = await ws.waitFor((f) => f.t === 'call.state' && f.ch === id);
    expect(snap.d.call.invited_ids).toEqual([U.editor2, U.viewer].sort());
    expect((await call('callDecline', 'viewer', id)).body.call.declined_ids).toEqual([U.viewer]);
    await call('callAnswer', 'editor2', id);
    await joined(id, U.editor);
    await joined(id, U.editor2);
    // 거절한 사람도 나중에 들어갈 수 있다
    expect((await call('callStart', 'viewer', id)).body.call.state).toBe('active');
    await left(id, U.editor);
    await sleep(30);
    expect((await call('callStart', 'editor', id)).body.call.state).toBe('active');
    await left(id, U.editor2);
    expect((await ws.waitFor((f) => f.t === 'call.state' && f.d.call === null)).d.reason).toBe('ended');
    ws.close();
  });

  it('refuses channels that are not DMs, AI accounts and non-members', async () => {
    const pub = await s.call('channelCreate', { token: tok.editor, body: { kind: 'public', name: '통화-안-됨', mode: 'chat' } });
    const r = await call('callStart', 'editor', pub.body.channel.id);
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('not_dm_channel');
    const id = await dm('editor', U.viewer);
    expect((await call('callStart', 'admin', id)).status).toBe(404);
    const aiDm = await dm('editor', U.ai);
    expect((await call('callStart', 'ai', aiDm)).status).toBe(403);
    // 상대가 AI뿐이면 걸 상대가 없다
    expect((await call('callStart', 'editor', aiDm)).body.details.reason).toBe('no_one_to_call');
  });
});
