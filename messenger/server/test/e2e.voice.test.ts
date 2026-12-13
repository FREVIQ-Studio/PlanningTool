// e2e: 음성 채널 입장 토큰·LiveKit 웹훅·참여자 알림·내보내기 (selfhost-voice-design 4장)
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { TestServer, U, WsClient } from './helpers';
import { reconcileVoice, setVoiceFetch, signJwt, verifyJwt, VOICE_WEBHOOK_PATH } from '../src/services/voice';

const KEY = 'APIfolio';
const SECRET = 'voice-secret-0123456789abcdef0123456789abcdef';

let s: TestServer;
const tok: Record<string, string> = {};
let calls: { method: string; body: any; auth: string }[] = [];
let rooms: Record<string, string[]> = {};

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-voice-'));
  writeFileSync(join(dir, 'livekit-secret'), SECRET);
  s = await TestServer.start({ dir, config: { voice: { api_key: KEY, api_secret_file: join(dir, 'livekit-secret') } } });
  for (const k of ['admin', 'editor', 'viewer', 'ai'] as const) tok[k] = (await s.login(U[k], k === 'ai' ? { kind: 'cli', version: '0.6.0', agent: 'claude' } : undefined)).token;
  // LiveKit 서버 API 흉내
  setVoiceFetch(async (url, init) => {
    const method = String(url).split('/').pop()!;
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ method, body, auth: String((init?.headers as Record<string, string>).authorization) });
    if (method === 'ListRooms') return new Response(JSON.stringify({ rooms: Object.keys(rooms).map((name) => ({ name })) }));
    if (method === 'ListParticipants') return new Response(JSON.stringify({ participants: (rooms[body.room] ?? []).map((identity) => ({ identity })) }));
    if (method === 'RemoveParticipant') {
      rooms[body.room] = (rooms[body.room] ?? []).filter((u) => u !== body.identity);
      return new Response('{}');
    }
    return new Response('{}', { status: 404 });
  });
});
afterAll(async () => {
  setVoiceFetch(null);
  await s.stop();
});
afterEach(() => {
  calls = [];
  rooms = {};
});

async function channel(name: string, mode: 'chat' | 'voice', kind: 'public' | 'private' = 'public', members: string[] = []) {
  const r = await s.call('channelCreate', { token: tok.editor, body: { kind, name, mode, member_ids: members } });
  expect(r.status).toBe(200);
  return r.body.channel.id as number;
}

function hook(event: Record<string, unknown>, secret = SECRET) {
  const body = Buffer.from(JSON.stringify(event));
  const now = Math.floor(s.ctx.clock.now() / 1000);
  const jwt = signJwt({ iss: KEY, nbf: now, exp: now + 300, sha256: createHash('sha256').update(body).digest('base64') }, secret);
  return s.raw('POST', VOICE_WEBHOOK_PATH, { headers: { authorization: jwt, 'content-type': 'application/webhook+json' }, body, secret: null });
}

describe('voice join', () => {
  it('gives a microphone and screen-share LiveKit token to channel members', async () => {
    const id = await channel('음성-회의', 'voice');
    expect((await s.call('channelJoin', { token: tok.viewer, params: { channel_id: id } })).status).toBe(200);
    const r = await s.call('voiceJoin', { token: tok.viewer, params: { channel_id: id } });
    expect(r.status).toBe(200);
    const j = P.VoiceJoinResponse.parse(r.body);
    expect(j.room).toBe(`ch-${id}`);
    const claims = verifyJwt(j.token, SECRET, Math.floor(s.ctx.clock.now() / 1000))!;
    expect(claims).toMatchObject({ iss: KEY, sub: U.viewer, video: { room: `ch-${id}`, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false, canPublishSources: ['microphone', 'screen_share', 'screen_share_audio'], canUpdateOwnMetadata: true } });
    expect((claims.exp as number) - (claims.nbf as number)).toBeLessThanOrEqual(610);
  });

  it('refuses non-members, chat channels, AI accounts and hidden channels', async () => {
    const id = await channel('음성-문', 'voice');
    const notMember = await s.call('voiceJoin', { token: tok.viewer, params: { channel_id: id } });
    expect(notMember.status).toBe(403);
    expect(notMember.body.details.reason).toBe('not_member');
    const chat = await channel('채팅-문', 'chat');
    const wrong = await s.call('voiceJoin', { token: tok.editor, params: { channel_id: chat } });
    expect(wrong.status).toBe(422);
    expect(wrong.body.details.reason).toBe('not_voice_channel');
    const ai = await s.call('voiceJoin', { token: tok.ai, params: { channel_id: id } });
    expect(ai.status).toBe(403);
    const hidden = await channel('비밀-음성', 'voice', 'private');
    expect((await s.call('voiceJoin', { token: tok.viewer, params: { channel_id: hidden } })).status).toBe(404);
  });
});

describe('voice participants', () => {
  it('tracks webhook joins/leaves, shows them in channel views and tells members', async () => {
    const id = await channel('음성-알림', 'voice', 'private', [U.viewer]);
    const sync = P.SyncResponse.parse((await s.call('sync', { token: tok.viewer })).body);
    const ws = await WsClient.connect(s.port);
    ws.hello(tok.viewer, { epoch: sync.epoch, last_event_id: sync.sync_event_id });
    await ws.waitFor((f) => f.t === 'ready');

    expect((await hook({ event: 'participant_joined', room: { name: `ch-${id}` }, participant: { identity: U.editor } })).status).toBe(200);
    const ev = P.ServerFrame.parse(await ws.waitFor((f) => f.t === 'voice.state' && f.ch === id));
    expect(ev).toMatchObject({ d: { channel_id: id, user_ids: [U.editor] } });
    const got = await s.call('channelGet', { token: tok.viewer, params: { channel_id: id } });
    expect(got.body.channel.voice_user_ids).toEqual([U.editor]);

    // 구성원이 아닌 사람이 들어오면 내보낸다
    await hook({ event: 'participant_joined', room: { name: `ch-${id}` }, participant: { identity: U.admin } });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.some((c) => c.method === 'RemoveParticipant' && c.body.identity === U.admin)).toBe(true);
    expect((await s.call('channelGet', { token: tok.viewer, params: { channel_id: id } })).body.channel.voice_user_ids).toEqual([U.editor]);

    await hook({ event: 'participant_left', room: { name: `ch-${id}` }, participant: { identity: U.editor } });
    expect(P.ServerFrame.parse(await ws.waitFor((f) => f.t === 'voice.state' && f.ch === id && f.d.user_ids.length === 0))).toBeTruthy();
    ws.close();
  });

  it('ignores webhooks with a bad signature or a changed body', async () => {
    const id = await channel('음성-서명', 'voice');
    const bad = await hook({ event: 'participant_joined', room: { name: `ch-${id}` }, participant: { identity: U.editor } }, 'wrong-secret-wrong-secret-wrong-secret!!');
    expect(bad.status).toBe(401);
    const body = Buffer.from(JSON.stringify({ event: 'participant_joined', room: { name: `ch-${id}` }, participant: { identity: U.editor } }));
    const now = Math.floor(s.ctx.clock.now() / 1000);
    const jwt = signJwt({ iss: KEY, nbf: now, exp: now + 300, sha256: createHash('sha256').update('other').digest('base64') }, SECRET);
    expect((await s.raw('POST', VOICE_WEBHOOK_PATH, { headers: { authorization: jwt }, body, secret: null })).status).toBe(401);
    expect((await s.call('channelGet', { token: tok.editor, params: { channel_id: id } })).body.channel.voice_user_ids).toEqual([]);
  });

  it('kicks people who leave the channel and reconciles with LiveKit', async () => {
    const id = await channel('음성-정리', 'voice');
    await s.call('channelJoin', { token: tok.viewer, params: { channel_id: id } });
    await hook({ event: 'participant_joined', room: { name: `ch-${id}` }, participant: { identity: U.viewer } });
    rooms[`ch-${id}`] = [U.viewer];
    expect((await s.call('channelLeave', { token: tok.viewer, params: { channel_id: id } })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.find((c) => c.method === 'RemoveParticipant')?.body).toEqual({ room: `ch-${id}`, identity: U.viewer });
    // 맞추기: LiveKit에 있는 구성원은 넣고, 아닌 사람은 내보낸다
    rooms = { [`ch-${id}`]: [U.editor, U.viewer], 'not-a-folio-room': ['x'] };
    await reconcileVoice(s.ctx);
    expect((await s.call('channelGet', { token: tok.editor, params: { channel_id: id } })).body.channel.voice_user_ids).toEqual([U.editor]);
    expect(rooms[`ch-${id}`]).toEqual([U.editor]);
    const admin = calls.find((c) => c.method === 'ListParticipants')!;
    const claims = verifyJwt(admin.auth.replace('Bearer ', ''), SECRET, Math.floor(s.ctx.clock.now() / 1000));
    expect(claims).toMatchObject({ iss: KEY, video: { roomAdmin: true, room: `ch-${id}` } });
    rooms = {};
    await reconcileVoice(s.ctx);
    expect((await s.call('channelGet', { token: tok.editor, params: { channel_id: id } })).body.channel.voice_user_ids).toEqual([]);
  });
});

describe('voice off', () => {
  let off: TestServer;
  beforeAll(async () => {
    off = await TestServer.start();
  });
  afterAll(async () => {
    await off.stop();
  });
  it('answers voice_unavailable when LiveKit is not configured', async () => {
    const t = (await off.login(U.editor)).token;
    const c = await off.call('channelCreate', { token: t, body: { kind: 'public', name: '음성', mode: 'voice' } });
    const r = await off.call('voiceJoin', { token: t, params: { channel_id: c.body.channel.id } });
    expect(r.status).toBe(503);
    expect(r.body.details.reason).toBe('voice_unavailable');
    expect((await off.raw('POST', VOICE_WEBHOOK_PATH, { body: '{}', secret: null })).status).toBe(403);
  });
});
