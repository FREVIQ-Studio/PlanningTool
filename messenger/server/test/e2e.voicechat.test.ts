// e2e: 음성 채널 채팅 (selfhost-voice-design 5.4). 글·스레드·파일·검색·안 읽음·알림·권한이 일반 채널과 같고,
// 'voice_chat'을 모르는 옛 앱에는 지울 수 없는 안 읽은 수가 생기지 않는다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { TestServer, U, WsClient } from './helpers';

let s: TestServer;
const tok: Record<string, string> = {};
const NEW_APP = { [P.HEADERS.clientFeatures]: P.CLIENT_FEATURES.voiceChat };
let pub = 0;
let priv = 0;

const send = (who: string, ch: number, body: Record<string, unknown>) => s.call('messageSend', { token: tok[who], params: { channel_id: ch }, body });
const cursor = async () => {
  const r = await s.call('sync', { token: tok.admin });
  return { epoch: r.body.epoch as string, last_event_id: r.body.sync_event_id as number };
};
async function connect(token: string, features?: string[], resume?: { epoch: string; last_event_id: number }) {
  const c = await WsClient.connect(s.port);
  c.send({ t: 'hello', v: 1, token, resume: resume ?? (await cursor()), client: { kind: 'app', version: '0.8.0', ...(features ? { features } : {}) } });
  await c.waitFor((f) => f.t === 'ready' && f.resumed);
  return c;
}

beforeAll(async () => {
  s = await TestServer.start();
  for (const k of ['admin', 'editor', 'viewer', 'editor2'] as const) tok[k] = (await s.login(U[k])).token;
  tok.ai = (await s.login(U.ai, { kind: 'cli', version: '0.8.0', agent: 'claude-code' })).token;
  const mk = async (kind: 'public' | 'private', name: string, ids: string[]) =>
    (await s.call('channelCreate', { token: tok.editor, body: { kind, name, mode: 'voice', member_ids: ids } })).body.channel.id as number;
  pub = await mk('public', '작전실', [U.viewer, U.ai]);
  priv = await mk('private', '비밀작전실', [U.viewer]);
});
afterAll(async () => { await s.stop(); });

describe('음성 채널 채팅', () => {
  it('서버가 기능을 알린다', async () => {
    const m = P.MetaResponse.parse((await s.call('meta')).body);
    expect(m.features).toContain(P.SERVER_FEATURES.voiceChat);
    // 옛 서버 응답(features 없음)도 읽는다
    const { features: _f, ...old } = m;
    expect(P.MetaResponse.parse(old).features).toEqual([]);
  });

  it('글·파일·스레드를 쓰고 읽고 찾는다. 제목은 받지 않는다', async () => {
    const up = await s.upload(tok.editor, Buffer.from('log'), '재현.txt', 'text/plain');
    const r = await send('editor', pub, { body: '맵 경로 /Game/Maps/Arena 참고 DOC-12', file_ids: [up.body.file.id] });
    expect(r.status).toBe(200);
    const root = P.MessageResponse.parse(r.body).message;
    expect(root.seq).toBe(1);
    expect(root.files[0]!.name).toBe('재현.txt');
    const reply = await send('ai', pub, { body: '확인했습니다', thread_root_id: root.id });
    expect(reply.status).toBe(200);
    const list = await s.call('messageList', { token: tok.viewer, params: { channel_id: pub } });
    expect(list.body.messages).toHaveLength(1);
    expect(list.body.messages[0].reply_count).toBe(1);
    const hits = await s.call('search', { token: tok.viewer, query: { q: 'Arena' } });
    expect(hits.body.hits.map((h: { message: { id: number } }) => h.message.id)).toEqual([root.id]);
    const titled = await send('editor', pub, { body: 'x', title: '제목' });
    expect(titled.status).toBe(422);
    expect(titled.body.details.reason).toBe('title_not_allowed');
  });

  it('권한: 구성원만 읽고 쓴다. 비공개 음성 채널은 관리자에게도 없는 것처럼 보인다', async () => {
    const m = (await send('editor', priv, { body: '비밀작전 암호는 참나무' })).body.message.id as number;
    expect((await send('editor2', pub, { body: 'x' })).status).toBe(403);
    for (const who of ['admin', 'editor2']) {
      expect((await send(who, priv, { body: 'x' })).status).toBe(404);
      expect((await s.call('messageList', { token: tok[who], params: { channel_id: priv } })).status).toBe(404);
      expect((await s.call('messageGet', { token: tok[who], params: { message_id: m } })).status).toBe(404);
      expect((await s.call('search', { token: tok[who], query: { q: '참나무' } })).body.hits).toEqual([]);
    }
    await s.call('channelArchive', { token: tok.editor, params: { channel_id: priv } });
    const after = await send('editor', priv, { body: 'x' });
    expect(after.status).toBe(422);
    expect(after.body.details.reason).toBe('channel_archived');
  });

  it('새 앱: 안 읽은 수·멘션·이벤트가 온다. 읽으면 사라진다', async () => {
    const from = await cursor();
    const c = await connect(tok.viewer, [P.CLIENT_FEATURES.voiceChat], from);
    const id = (await send('editor', pub, { body: `@[이열람](${U.viewer}) 이쪽 봐 주세요` })).body.message.id;
    await c.waitFor((f) => f.t === 'message.created' && f.d.message.id === id);
    await c.waitFor((f) => f.t === 'notification' && f.d.item.message_id === id && f.d.item.kind === 'mention');
    c.close();
    const ch = (r: { body: Record<string, any> }) => r.body.channels.find((x: { id: number }) => x.id === pub);
    const sync = await s.call('sync', { token: tok.viewer, headers: NEW_APP });
    expect(ch(sync).me).toMatchObject({ unread_count: 2, mention_count: 1 });
    const read = await s.call('markRead', { token: tok.viewer, params: { channel_id: pub }, body: {}, headers: NEW_APP });
    expect(read.body).toMatchObject({ unread_count: 0, mention_count: 0 });
  });

  it('옛 앱: 글 이벤트와 안 읽은 수는 오지 않고 나를 부른 알림만 온다(실시간·재전송 모두)', async () => {
    const from = await cursor();
    const old = await connect(tok.viewer, undefined, from);
    const id = (await send('editor', pub, { body: `@[이열람](${U.viewer}) 옛 앱 확인` })).body.message.id;
    await s.call('reactionAdd', { token: tok.editor, params: { message_id: id }, body: { emoji: '👍' } });
    await old.waitFor((f) => f.t === 'notification' && f.d.item.message_id === id);
    await old.settle();
    expect(old.events().map((f) => f.t)).toEqual(['notification']);
    old.close();
    const replay = await connect(tok.viewer, undefined, from);
    await replay.waitFor((f) => f.t === 'notification');
    await replay.settle();
    expect(replay.events().map((f) => f.t)).toEqual(['notification']);
    replay.close();

    const sync = await s.call('sync', { token: tok.viewer });
    expect(sync.body.channels.find((x: { id: number }) => x.id === pub).me).toMatchObject({ unread_count: 0, mention_count: 0 });
    const un = async (headers?: Record<string, string>) =>
      (await s.call('unread', { token: tok.viewer, headers })).body.channels.find((x: { channel_id: number }) => x.channel_id === pub);
    expect(await un()).toMatchObject({ unread_count: 0, mention_count: 0 });
    expect(await un(NEW_APP)).toMatchObject({ unread_count: 1, mention_count: 1 });
  });

  it('CLI는 기능을 알리지 않아도 안 읽은 수를 그대로 받는다', async () => {
    const r = await s.call('unread', { token: tok.ai });
    expect(r.body.channels.find((x: { channel_id: number }) => x.channel_id === pub).unread_count).toBeGreaterThan(0);
  });
});
