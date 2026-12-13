// 언급된 대화: 코드를 인용한 메시지만, 내가 구성원인 채널만, DM은 켤 때만, 버전 거르기, 쪽 넘김, 고침·지움 반영.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestServer, U } from './helpers';

let s: TestServer;
let ed: string;
let vw: string;
let e2: string;
let pub: number;
let priv: number;
let dm: number;
const ids: Record<string, number> = {};

const get = (token: string, query: Record<string, string>) => s.call('refMessages', { token, query });
async function list(token: string, query: Record<string, string>) {
  const r = await get(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { ids: (r.body.hits as { message: { id: number } }[]).map((h) => h.message.id), total: r.body.total as number, next: r.body.next_cursor as string | null, hits: r.body.hits };
}
const send = async (t: string, ch: number, body: string, extra: Record<string, unknown> = {}) => {
  const r = await s.call('messageSend', { token: t, params: { channel_id: ch }, body: { body, ...extra } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.message.id as number;
};

beforeAll(async () => {
  s = await TestServer.start();
  ed = (await s.login(U.editor)).token;
  vw = (await s.login(U.viewer)).token;
  e2 = (await s.login(U.editor2)).token;
  pub = (await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '기획', member_ids: [U.viewer] } })).body.channel.id;
  priv = (await s.call('channelCreate', { token: ed, body: { kind: 'private', name: '비공개', member_ids: [U.editor2] } })).body.channel.id;
  dm = (await s.call('dmOpen', { token: ed, body: { user_ids: [U.viewer] } })).body.channel.id;
  ids.a = await send(ed, pub, '전투 규칙 [DOC-12@v3] 봐 주세요');
  ids.b = await send(vw, pub, 'DOC-12 다시 정리, doc-12@v2와 DOC-12@v3 비교');
  ids.other = await send(ed, pub, 'DOC-120과 ISSUE-12는 다른 것');
  ids.reply = await send(ed, pub, '답글에서도 DOC-12', { thread_root_id: ids.a });
  ids.secret = await send(ed, priv, '비공개 DOC-12');
  ids.dm = await send(ed, dm, 'DM에서 DOC-12');
  ids.build = await send(ed, pub, 'BUILD-0.0.3-RC1 확인');
});
afterAll(async () => {
  await s.stop();
});

describe('refMessages', () => {
  it('finds only messages that quote the exact code, newest first, once each', async () => {
    const r = await list(vw, { kind: 'doc', target: '12' });
    expect(r.ids).toEqual([ids.reply, ids.b, ids.a]);
    expect(r.total).toBe(3);
    expect(r.hits.map((h: { versions: number[] }) => h.versions)).toEqual([[], [2, 3], [3]]);
    expect(r.hits[0]).toMatchObject({ channel_name: '기획', channel_kind: 'public', message: { thread_root_id: ids.a } });
    expect((await list(vw, { kind: 'issue', target: '12' })).ids).toEqual([ids.other]);
    expect((await list(vw, { kind: 'item', target: '12' })).ids).toEqual([]);
    expect((await list(vw, { kind: 'build', target: '0.0.3-rc1' })).ids).toEqual([ids.build]);
  });

  it('counts only channels the reader belongs to', async () => {
    // 비공개 채널: 구성원만. 공개 채널이라도 참여하지 않으면 세지 않는다
    expect(await list(ed, { kind: 'doc', target: '12' })).toMatchObject({ ids: [ids.secret, ids.reply, ids.b, ids.a], total: 4 });
    expect(await list(e2, { kind: 'doc', target: '12' })).toMatchObject({ ids: [ids.secret], total: 1 });
    const admin = (await s.login(U.admin)).token;
    expect(await list(admin, { kind: 'doc', target: '12', include_dm: 'true' })).toMatchObject({ ids: [], total: 0 });
  });

  it('leaves DMs out unless asked, and never shows other people’s DMs', async () => {
    expect((await list(vw, { kind: 'doc', target: '12', include_dm: 'true' })).ids).toEqual([ids.dm, ids.reply, ids.b, ids.a]);
    expect((await list(e2, { kind: 'doc', target: '12', include_dm: 'true' })).ids).toEqual([ids.secret]);
  });

  it('filters by version and pages', async () => {
    expect((await list(vw, { kind: 'doc', target: '12', version: '3' })).ids).toEqual([ids.b, ids.a]);
    expect((await list(vw, { kind: 'doc', target: '12', version: '2' })).ids).toEqual([ids.b]);
    const p1 = await list(vw, { kind: 'doc', target: '12', limit: '2' });
    expect(p1).toMatchObject({ ids: [ids.reply, ids.b], total: 3, next: String(ids.b) });
    expect(await list(vw, { kind: 'doc', target: '12', limit: '2', cursor: p1.next! })).toMatchObject({ ids: [ids.a], total: 3, next: null });
  });

  it('rejects bad targets and needs a session', async () => {
    for (const q of [{ kind: 'msg', target: '1' }, { kind: 'doc', target: '0.0.3' }, { kind: 'build', target: '3' }, { kind: 'doc', target: '01' }, { kind: 'doc', target: '12', cursor: 'x' }] as Record<string, string>[]) {
      expect((await get(vw, q)).status, JSON.stringify(q)).toBe(422);
    }
    expect((await s.call('refMessages', { query: { kind: 'doc', target: '12' } })).status).toBe(401);
  });

  it('follows edits, deletes and leaving the channel', async () => {
    await s.call('messageEdit', { token: ed, params: { message_id: ids.reply! }, body: { body: '이제 ISSUE-77' } });
    expect((await list(vw, { kind: 'doc', target: '12' })).ids).toEqual([ids.b, ids.a]);
    expect((await list(vw, { kind: 'issue', target: '77' })).ids).toEqual([ids.reply]);
    await s.call('messageDelete', { token: vw, params: { message_id: ids.b! } });
    expect(await list(vw, { kind: 'doc', target: '12' })).toMatchObject({ ids: [ids.a], total: 1 });
    await s.call('channelLeave', { token: vw, params: { channel_id: pub } });
    expect(await list(vw, { kind: 'doc', target: '12' })).toMatchObject({ ids: [], total: 0 });
  });
});
