// 검색 (설계 6.4): 한국어 한·두·세 글자, 두 낱말, 영문 부분 일치, FTS 구문 문자, 멘션 ID 비일치, 고침·지움 반영, 비공개 누출 없음.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestServer, U } from './helpers';

let s: TestServer;
let ed: string;
let vw: string;
let e2: string;
let pub: number;
let priv: number;
const ids: Record<string, number> = {};

async function q(token: string, query: Record<string, string>) {
  const r = await s.call('search', { token, query });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.hits as { message: { id: number; body: string } }[]).map((h) => h.message.id);
}

beforeAll(async () => {
  s = await TestServer.start();
  ed = (await s.login(U.editor)).token;
  vw = (await s.login(U.viewer)).token;
  e2 = (await s.login(U.editor2)).token;
  pub = (await s.call('channelCreate', { token: ed, body: { kind: 'public', name: '검색', member_ids: [U.viewer] } })).body.channel.id;
  priv = (await s.call('channelCreate', { token: e2, body: { kind: 'private', name: '숨김' } })).body.channel.id;
  const send = async (t: string, ch: number, body: string) => (await s.call('messageSend', { token: t, params: { channel_id: ch }, body: { body } })).body.message.id as number;
  ids.a = await send(ed, pub, '빌드 일정은 금요일입니다');
  ids.b = await send(ed, pub, '레벨 디자인 검토 회의');
  ids.c = await send(ed, pub, 'Deploying the HotfixBuild now');
  ids.d = await send(ed, pub, `@[이열람](${U.viewer}) 확인 부탁`);
  ids.e = await send(ed, pub, '물 한 잔');
  ids.f = await send(ed, pub, 'quote "x" AND (y) OR z* NEAR -w');
  ids.secret = await send(e2, priv, '빌드 일정 비밀');
});
afterAll(async () => {
  await s.stop();
});

describe('search', () => {
  it('Korean two- and three-character words match as bigram phrases', async () => {
    expect(await q(vw, { q: '빌드' })).toEqual([ids.a]);
    expect(await q(vw, { q: '금요일' })).toEqual([ids.a]);
    expect(await q(vw, { q: '요일' })).toEqual([ids.a]); // 부분 일치
    expect(await q(vw, { q: '일금' })).toEqual([]); // 순서가 다르면 아니다
  });

  it('a one-character word falls back to LIKE', async () => {
    expect(await q(vw, { q: '물' })).toEqual([ids.e]);
    expect(await q(vw, { q: '잔' })).toEqual([ids.e]);
  });

  it('two words are ANDed', async () => {
    expect(await q(vw, { q: '레벨 회의' })).toEqual([ids.b]);
    expect(await q(vw, { q: '레벨 금요일' })).toEqual([]);
    expect(await q(vw, { q: '물 잔' })).toEqual([ids.e]);
  });

  it('English substring is case-insensitive', async () => {
    expect(await q(vw, { q: 'hotfix' })).toEqual([ids.c]);
    expect(await q(vw, { q: 'FIXBUI' })).toEqual([ids.c]);
  });

  it('FTS syntax characters are treated as text, never as syntax errors', async () => {
    for (const raw of ['"', 'AND', '(y)', 'z*', 'NEAR', '-w', '"x" OR', '*', '^', ':', "'"]) {
      const r = await s.call('search', { token: vw, query: { q: raw } });
      expect(r.status, raw).toBe(200);
    }
    expect(await q(vw, { q: 'NEAR' })).toEqual([ids.f]);
  });

  it('mention ids are not searchable but the display name is', async () => {
    expect(await q(vw, { q: U.viewer.slice(0, 8) })).toEqual([]);
    expect(await q(vw, { q: '이열람' })).toEqual([ids.d]);
  });

  it('edits and deletes are reflected', async () => {
    await s.call('messageEdit', { token: ed, params: { message_id: ids.b }, body: { body: '아트 리뷰 회의' } });
    expect(await q(vw, { q: '레벨' })).toEqual([]);
    expect(await q(vw, { q: '아트' })).toEqual([ids.b]);
    await s.call('messageDelete', { token: ed, params: { message_id: ids.b } });
    expect(await q(vw, { q: '아트' })).toEqual([]);
  });

  it('never leaks private channels or non-member channels', async () => {
    expect(await q(vw, { q: '비밀' })).toEqual([]);
    expect(await q(ed, { q: '빌드' })).toEqual([ids.a]);
    expect(await q(e2, { q: '빌드' })).toEqual([ids.secret]); // e2는 검색 채널 구성원이 아니다
    expect(await q(vw, { q: '빌드', channel_id: String(priv) })).toEqual([]);
  });

  it('paginates with a cursor', async () => {
    for (let i = 0; i < 5; i++) await s.call('messageSend', { token: ed, params: { channel_id: pub }, body: { body: `페이지 ${i}` } });
    const r1 = await s.call('search', { token: ed, query: { q: '페이지', limit: '2' } });
    expect(r1.body.hits).toHaveLength(2);
    const r2 = await s.call('search', { token: ed, query: { q: '페이지', limit: '10', cursor: r1.body.next_cursor } });
    expect(r2.body.hits).toHaveLength(3);
    expect(r2.body.next_cursor).toBeNull();
  });
});
