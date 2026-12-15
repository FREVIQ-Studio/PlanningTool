// e2e: 채널 메시지 고정과 개인 저장함 (messenger-design 6.7)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { TestServer, U, WsClient } from './helpers';

let s: TestServer;
const tok: Record<string, string> = {};
let pub = 0; // 소유자 editor, 구성원 viewer·ai·editor2·admin
let priv = 0; // 소유자 editor, 구성원 viewer
let dm = 0; // editor·viewer

type Who = 'admin' | 'editor' | 'viewer' | 'editor2' | 'ai';
const send = async (who: Who, ch: number, body: string, extra: Record<string, unknown> = {}) => {
  const r = await s.call('messageSend', { token: tok[who], params: { channel_id: ch }, body: { body, ...extra } });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.message.id as number;
};
const pin = (who: Who, id: number) => s.call('pinAdd', { token: tok[who], params: { message_id: id } });
const unpin = (who: Who, id: number) => s.call('pinRemove', { token: tok[who], params: { message_id: id } });
const pinsOf = async (who: Who, ch: number) => P.PinListResponse.parse((await s.call('pinList', { token: tok[who], params: { channel_id: ch } })).body).pins;
const save = (who: Who, id: number) => s.call('savedAdd', { token: tok[who], params: { message_id: id } });
const savedOf = async (who: Who, query: Record<string, string> = {}) => P.SavedListResponse.parse((await s.call('savedList', { token: tok[who], query })).body);
const syncOf = async (who: Who) => P.SyncResponse.parse((await s.call('sync', { token: tok[who] })).body);
async function connect(who: Who) {
  const r = await syncOf(who);
  const c = await WsClient.connect(s.port);
  c.hello(tok[who]!, { epoch: r.epoch, last_event_id: r.sync_event_id });
  await c.waitFor((f) => f.t === 'ready');
  return c;
}

beforeAll(async () => {
  s = await TestServer.start();
  for (const k of ['admin', 'editor', 'viewer', 'editor2'] as const) tok[k] = (await s.login(U[k])).token;
  tok.ai = (await s.login(U.ai, { kind: 'cli', version: '0.8.0', agent: 'claude-code' })).token;
  const mk = async (kind: string, name: string, ids: string[]) =>
    (await s.call('channelCreate', { token: tok.editor, body: { kind, name, member_ids: ids } })).body.channel.id as number;
  pub = await mk('public', '고정', [U.viewer, U.ai, U.editor2, U.admin]);
  priv = await mk('private', '비밀고정', [U.viewer]);
  dm = (await s.call('dmOpen', { token: tok.editor, body: { user_ids: [U.viewer] } })).body.channel.id;
});
afterAll(async () => { await s.stop(); });

describe('고정', () => {
  it('서버가 기능을 알린다', async () => {
    expect((await s.call('meta')).body.features).toEqual(expect.arrayContaining(['pins', 'saved']));
  });

  it('고정하면 메시지·채널·목록·이벤트에 나타나고, 풀면 사라진다', async () => {
    const id = await send('viewer', pub, '빌드는 금요일 4시');
    const ws = await connect('editor2');
    const out = await connect('ai');
    const r = P.PinResponse.parse((await pin('viewer', id)).body);
    expect(r).toMatchObject({ message_id: id, channel_id: pub, pinned: true, pin_count: 1, duplicate: false });
    const e = await ws.waitFor((f) => f.t === 'pin.added');
    expect(P.ServerEvent.parse(e).d).toMatchObject({ message_id: id, channel_id: pub, user_id: U.viewer, pin_count: 1 });
    const got = (await s.call('messageGet', { token: tok.editor, params: { message_id: id } })).body.message;
    expect(got.pinned_at).toBe(r.pinned_at);
    expect((await syncOf('editor')).channels.find((c) => c.id === pub)!.pin_count).toBe(1);
    expect((await pinsOf('ai', pub)).map((p) => [p.message.id, p.pinned_by])).toEqual([[id, U.viewer]]);
    // 다시 고정해도 그대로 성공하고 이벤트는 더 나가지 않는다
    expect((await pin('editor', id)).body).toMatchObject({ pinned: true, pin_count: 1 });
    expect((await unpin('viewer', id)).body).toMatchObject({ pinned: false, pinned_at: null, pin_count: 0 });
    await ws.waitFor((f) => f.t === 'pin.removed');
    await ws.settle();
    expect(ws.events().map((x) => x.t)).toEqual(['pin.added', 'pin.removed']);
    expect((await unpin('viewer', id)).status).toBe(200);
    ws.close();
    out.close();
  });

  it('같은 요청 ID로 다시 보내면 한 번만 실행한다', async () => {
    const id = await send('editor', pub, '멱등');
    const requestId = '11111111-2222-4333-8444-555555555555';
    const o = { token: tok.editor, params: { message_id: id }, requestId };
    expect((await s.call('pinAdd', o)).body.duplicate).toBe(false);
    expect((await s.call('pinAdd', o)).body).toMatchObject({ duplicate: true, pinned: true, message_id: id });
    await unpin('editor', id);
  });

  it('답글도 고정한다. 지운 글은 고정할 수 없고, 고정한 글을 지우면 풀린다', async () => {
    const root = await send('editor', pub, '뿌리');
    const reply = await send('viewer', pub, '답글 결론', { thread_root_id: root });
    expect((await pin('editor2', reply)).status).toBe(200);
    const ws = await connect('editor');
    await s.call('messageDelete', { token: tok.viewer, params: { message_id: reply } });
    await ws.waitFor((f) => f.t === 'message.deleted');
    expect(ws.events().map((x) => x.t).slice(0, 2)).toEqual(['pin.removed', 'message.deleted']);
    ws.close();
    expect(await pinsOf('editor', pub)).toEqual([]);
    expect((await pin('editor', reply)).status).toBe(404);
  });

  it('고정 푸는 권한: 고정한 사람·글쓴이·채널 소유자·관리자(30분 안)만', async () => {
    const fresh = async (author: Who, by: Who) => { const id = await send(author, pub, `${author}→${by}`); expect((await pin(by, id)).status).toBe(200); return id; };
    // editor2: 남의 글을 남이 고정한 것은 못 푼다
    let id = await fresh('viewer', 'editor');
    const no = await unpin('editor2', id);
    expect([no.status, no.body.details.reason]).toEqual([403, 'unpin_forbidden']);
    expect((await unpin('viewer', id)).status).toBe(200); // 글쓴이
    id = await fresh('viewer', 'editor2');
    expect((await unpin('editor', id)).status).toBe(200); // 채널 소유자
    id = await fresh('viewer', 'editor2');
    expect((await unpin('editor2', id)).status).toBe(200); // 고정한 사람
    // AI는 자기가 고정했거나 쓴 것만
    id = await fresh('viewer', 'ai');
    expect((await unpin('ai', id)).status).toBe(200);
    id = await fresh('viewer', 'editor');
    expect((await unpin('ai', id)).body.details.reason).toBe('unpin_forbidden');
    // 관리자는 되고, 소유자가 아니므로 감사 기록이 남는다
    tok.admin = (await s.login(U.admin)).token;
    expect((await unpin('admin', id)).status).toBe(200);
    expect(s.ctx.db.get("select 1 from audit_log where action = 'message.unpin_as_admin' and target = ?", String(id))).toBeTruthy();
    // 재확인 30분이 지나면 관리자 권한으로는 못 푼다
    id = await fresh('viewer', 'editor');
    s.clock.advance(31 * 60_000);
    expect((await unpin('admin', id)).body.details.reason).toBe('reverify_required');
    for (const k of ['admin', 'editor', 'viewer', 'editor2'] as const) tok[k] = (await s.login(U[k])).token;
    tok.ai = (await s.login(U.ai, { kind: 'cli', version: '0.8.0', agent: 'claude-code' })).token;
    await unpin('editor', id);
  });

  it('비공개 채널·DM은 구성원 밖에서 없는 것처럼 답하고 이벤트도 가지 않는다', async () => {
    const secret = await send('viewer', priv, '비공개 결정');
    const talk = await send('editor', dm, 'DM 글');
    const admin = await connect('admin');
    expect((await pin('viewer', secret)).status).toBe(200);
    expect((await pin('viewer', talk)).status).toBe(200);
    for (const who of ['admin', 'editor2', 'ai'] as const) {
      expect((await s.call('pinList', { token: tok[who], params: { channel_id: priv } })).status).toBe(404);
      expect((await s.call('pinList', { token: tok[who], params: { channel_id: dm } })).status).toBe(404);
      expect((await pin(who, secret)).status).toBe(404);
      expect((await unpin(who, talk)).status).toBe(404);
      expect((await save(who, secret)).status).toBe(404);
    }
    await admin.settle();
    expect(admin.events()).toEqual([]);
    admin.close();
    // DM에서는 상대도 풀 수 있다
    expect((await unpin('editor', talk)).status).toBe(200);
    const pubOut = (await s.call('channelCreate', { token: tok.editor2, body: { kind: 'public', name: '남의공개고정' } })).body.channel.id as number;
    expect((await s.call('pinList', { token: tok.viewer, params: { channel_id: pubOut } })).body.details.reason).toBe('not_member');
  });

  it('보관된 채널에서는 고정을 바꿀 수 없고 목록은 보인다', async () => {
    const ch = (await s.call('channelCreate', { token: tok.editor, body: { kind: 'private', name: '보관고정' } })).body.channel.id as number;
    const [a, b] = [await send('editor', ch, 'a'), await send('editor', ch, 'b')];
    await pin('editor', a);
    await s.call('channelArchive', { token: tok.editor, params: { channel_id: ch } });
    expect((await pin('editor', b)).body.details.reason).toBe('channel_archived');
    expect((await unpin('editor', a)).body.details.reason).toBe('channel_archived');
    expect(await pinsOf('editor', ch)).toHaveLength(1);
  });

  it('한 채널에 50개까지, 안내 메시지는 고정할 수 없다', async () => {
    const ch = (await s.call('channelCreate', { token: tok.editor, body: { kind: 'private', name: '한도' } })).body.channel.id as number;
    const first = await send('editor', ch, '첫 글');
    const now = s.clock.now();
    for (let i = 0; i < P.LIMITS.pinsPerChannelMax; i++) {
      const id = s.ctx.db.run("insert into messages (channel_id, seq, user_id, body, kind, created_at) values (?, ?, ?, 'x', 'user', ?)", ch, 100 + i, U.editor, now).lastInsertRowid;
      s.ctx.db.run('insert into pins (message_id, channel_id, pinned_by, pinned_at) values (?, ?, ?, ?)', id, ch, U.editor, now + i);
    }
    const over = await pin('editor', first);
    expect([over.status, over.body.details.reason]).toEqual([422, 'pin_limit']);
    const list = await pinsOf('editor', ch);
    expect(list).toHaveLength(50);
    expect(list[0]!.pinned_at > list[49]!.pinned_at).toBe(true);
    const sys = s.ctx.db.run("insert into messages (channel_id, seq, user_id, body, kind, created_at) values (?, 999, ?, '통화', 'system', ?)", dm, U.editor, now).lastInsertRowid;
    expect((await pin('editor', sys)).body.details.reason).toBe('not_pinnable');
  });
});

describe('저장함', () => {
  it('본인에게만 보이고 본인 기기에만 이벤트가 간다', async () => {
    const id = await send('editor', pub, '나중에 볼 글');
    const mine = await connect('viewer');
    const other = await connect('admin');
    const r = P.SavedResponse.parse((await save('viewer', id)).body);
    expect(r).toMatchObject({ message_id: id, saved: true });
    expect(P.ServerEvent.parse(await mine.waitFor((f) => f.t === 'saved.added')).d).toEqual({ message_id: id, saved_at: r.saved_at });
    await other.settle();
    expect(other.events()).toEqual([]);
    expect((await savedOf('viewer')).items.map((x) => [x.message.id, x.channel_name])).toEqual([[id, '고정']]);
    for (const who of ['admin', 'editor', 'editor2', 'ai'] as const) {
      expect((await savedOf(who)).items).toEqual([]);
      expect((await syncOf(who)).saved_message_ids).toEqual([]);
    }
    expect((await syncOf('viewer')).saved_message_ids).toEqual([id]);
    // 남이 지우려 해도 내 것은 그대로다
    expect((await s.call('savedRemove', { token: tok.editor, params: { message_id: id } })).body.saved).toBe(false);
    expect((await savedOf('viewer')).items).toHaveLength(1);
    expect((await s.call('savedRemove', { token: tok.viewer, params: { message_id: id } })).body.saved).toBe(false);
    await mine.waitFor((f) => f.t === 'saved.removed');
    mine.close();
    other.close();
  });

  it('최신순으로 나눠 읽고 DM은 뺄 수 있다', async () => {
    const ids: number[] = [];
    for (const [i, ch] of [pub, dm, pub, priv].entries()) {
      ids.push(await send('editor', ch, `저장 ${i}`));
      await save('viewer', ids[i]!);
      s.clock.advance(1000);
    }
    const a = await savedOf('viewer', { limit: '3' });
    const b = await savedOf('viewer', { limit: '3', cursor: a.next_cursor! });
    expect([...a.items, ...b.items].map((x) => x.message.id)).toEqual([...ids].reverse());
    expect(b.next_cursor).toBeNull();
    expect((await savedOf('viewer', { include_dm: 'false' })).items.map((x) => x.message.id)).toEqual([ids[3], ids[2], ids[0]]);
    expect((await s.call('savedList', { token: tok.viewer, query: { cursor: 'x' } })).status).toBe(422);
  });

  it('채널에서 나가면 저장한 글이 보이지 않고, 저장은 지울 수 있다. 글을 지우면 저장도 사라진다', async () => {
    const id = await send('editor', priv, '나갈 채널 글');
    await save('viewer', id);
    await s.call('channelKick', { token: tok.editor, params: { channel_id: priv, user_id: U.viewer } });
    expect((await savedOf('viewer')).items.some((x) => x.message.channel_id === priv)).toBe(false);
    expect((await s.call('savedRemove', { token: tok.viewer, params: { message_id: id } })).status).toBe(200);
    const gone = await send('editor', pub, '지울 글');
    await save('viewer', gone);
    const ws = await connect('viewer');
    await s.call('messageDelete', { token: tok.editor, params: { message_id: gone } });
    await ws.waitFor((f) => f.t === 'saved.removed');
    ws.close();
    expect((await syncOf('viewer')).saved_message_ids).not.toContain(gone);
    expect((await save('viewer', gone)).status).toBe(404);
  });

  it('1,000개까지 담는다', async () => {
    const id = await send('editor', pub, '넘치는 글');
    const now = s.clock.now();
    s.ctx.db.tx(() => {
      for (let i = 0; i < P.LIMITS.savedPerUserMax; i++) {
        const m = s.ctx.db.run("insert into messages (channel_id, seq, user_id, body, kind, created_at) values (?, ?, ?, 'x', 'user', ?)", pub, 10_000 + i, U.editor, now).lastInsertRowid;
        s.ctx.db.run('insert into saved_messages (user_id, message_id, saved_at) values (?, ?, ?)', U.editor2, m, now);
      }
    });
    expect((await save('editor2', id)).body.details.reason).toBe('saved_limit');
  });
});
