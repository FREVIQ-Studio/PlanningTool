import { describe, expect, it } from 'vitest';
import * as P from '@folio/messenger-protocol';
import { computeInputHash, fileIdFromRequestId } from '@folio/messenger-protocol/node';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-11T05:02:00.000Z';

const message = (over: Partial<P.Message> = {}): P.Message => ({
  id: 101, channel_id: 12, seq: 7, thread_root_id: null, user_id: U1, kind: 'user',
  body: `@[김기획](${U2}) DOC-12@v3 확인 부탁드려요`, client_msg_id: U2, via: { route: 'app', agent: null },
  is_ai: false, created_at: TS, edited_at: null, deleted_at: null, reply_count: 0, last_reply_at: null,
  mentions: [{ kind: 'user', target: U2 }], files: [], reactions: [], title: null, ...over,
});

describe('route table', () => {
  const routes = Object.values(P.ROUTES);
  it('op and method+path are unique', () => {
    expect(new Set(routes.map((r) => r.op)).size).toBe(routes.length);
    expect(new Set(routes.map((r) => `${r.method} ${r.path}`)).size).toBe(routes.length);
  });
  it('paths live under /v1 (except /healthz) and params match placeholders', () => {
    for (const r of routes) {
      if (r.op !== 'health') expect(r.path.startsWith(P.API_PREFIX + '/')).toBe(true);
      const holes = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      const keys = Object.keys((r.params as unknown as { shape: Record<string, unknown> }).shape).sort();
      expect(keys, r.op).toEqual(holes);
    }
  });
  it('every write needs an AI capability; reads need none except admin', () => {
    for (const r of routes) {
      if (r.write) expect(r.aiCap, r.op).not.toBeNull();
      if (!r.write && r.auth !== 'admin') expect(r.aiCap, r.op).toBeNull();
      if (r.write) expect(r.method, r.op).not.toBe('GET');
    }
  });
  it('only the pre-auth routes are unauthenticated (design 11.1)', () => {
    expect(routes.filter((r) => r.auth === 'none').map((r) => r.path).sort()).toEqual(['/healthz', '/v1/auth/ticket', '/v1/meta']);
  });
  it('buildPath encodes params', () => {
    expect(P.buildPath(P.ROUTES.messageList.path, { channel_id: 12 })).toBe('/v1/channels/12/messages');
    expect(P.buildPath(P.ROUTES.reactionRemove.path, { message_id: 3, emoji: '👍' })).toBe('/v1/messages/3/reactions/%F0%9F%91%8D');
    expect(() => P.buildPath(P.ROUTES.messageGet.path)).toThrow();
  });
});

describe('http schemas', () => {
  it('query strings coerce', () => {
    expect(P.MessageListQuery.parse({ before_seq: '40', limit: '20' })).toEqual({ before_seq: 40, limit: 20 });
    expect(P.MessageListQuery.parse({})).toEqual({ limit: 50 });
    expect(() => P.MessageListQuery.parse({ before_seq: '1', after_seq: '2' })).toThrow();
    expect(P.ChannelParams.parse({ channel_id: '12' })).toEqual({ channel_id: 12 });
    expect(P.UnreadQuery.parse({ channel_ids: '1,2,3' }).channel_ids).toEqual([1, 2, 3]);
    expect(P.InboxQuery.parse({ include_dm: 'true' })).toMatchObject({ include_dm: true, include_ai: false });
  });
  it('message send', () => {
    expect(P.MessageSendRequest.parse({ body: 'hi' })).toEqual({ body: 'hi', thread_root_id: null, file_ids: [], title: null });
    expect(() => P.MessageSendRequest.parse({ body: '   ' })).toThrow();
    expect(() => P.MessageSendRequest.parse({ body: 'x'.repeat(8001) })).toThrow();
    expect(P.MessageResponse.parse({ message: message(), duplicate: true }).duplicate).toBe(true);
  });
  it('responses tolerate added fields (forward compat within v1)', () => {
    const m = P.Message.parse({ ...message(), some_future_field: 1 });
    expect('some_future_field' in m).toBe(false);
  });
  it('channel names', () => {
    expect(P.ChannelName.parse(' 전투-기획 ')).toBe('전투-기획');
    expect(() => P.ChannelName.parse('#a')).toThrow();
    expect(() => P.ChannelName.parse('x'.repeat(81))).toThrow();
  });
  it('error body with object details', () => {
    const e = P.ErrorBody.parse({ code: 'PT409', message: '요청 ID가 다른 요청에 쓰였습니다.', details: { reason: 'request_id_reused', extra: 1 } });
    expect(e.details?.reason).toBe('request_id_reused');
    expect((e.details as Record<string, unknown>).extra).toBe(1);
    expect(P.errorStatus('PT429')).toBe(429);
  });
});

describe('websocket', () => {
  it('parses the design 7.2 example frames', () => {
    expect(P.ClientFrame.parse({ t: 'hello', v: 1, token: 'fm_sess_' + 'abcdefghijklmnopqrstuvwxyz', resume: { epoch: 'ep1', last_event_id: 18234 }, client: { kind: 'app', version: '0.6.0' } }).t).toBe('hello');
    expect(P.ServerFrame.parse({ t: 'ready', v: 1, epoch: 'ep1', heartbeat_ms: 25000, resumed: true, resync_reason: null }).t).toBe('ready');
    const f = P.ServerFrame.parse({ id: 18235, t: 'message.created', ch: 12, ts: TS, d: { message: message() } });
    expect(P.isSequencedEvent(f)).toBe(true);
    expect(P.isSequencedEvent(P.ServerFrame.parse({ t: 'ping' }))).toBe(false);
    expect(P.ClientFrame.parse({ t: 'pong' }).t).toBe('pong');
  });
  it('message.deleted carries design 7.3 fields', () => {
    const e = P.ServerEvent.parse({ id: 5, t: 'message.deleted', ch: 12, ts: TS, d: { id: 101, channel_id: 12, seq: null, author_id: U1, thread_root_id: 100 } });
    expect(e.t).toBe('message.deleted');
  });
  it('helloFrame uses the protocol version', () => {
    expect(P.helloFrame('fm_sess_x', { kind: 'cli', version: '0.6.0', agent: 'claude-code' }).v).toBe(P.PROTOCOL_VERSION);
  });
  it('event type lists cover the union exactly', () => {
    const all = P.ServerEvent.options.map((o) => o.shape.t.value).sort();
    expect([...P.CHANNEL_EVENT_TYPES, ...P.USER_EVENT_TYPES].sort()).toEqual(all);
  });
});

describe('auth and endpoint', () => {
  it('sign input is domain separated', () => {
    expect(P.signInput(P.SIGN_CONTEXT.ticket, 'k1', 'abc')).toBe('folio-messenger/ticket/v1.k1.abc');
  });
  it('signed blob shape', () => {
    expect(P.SignedBlob.safeParse({ kid: 'k1', payload: 'eyJhIjoxfQ', sig: 'A'.repeat(86) }).success).toBe(true);
    expect(P.SignedBlob.safeParse({ kid: 'k1', payload: 'a+b', sig: 'A'.repeat(86) }).success).toBe(false);
  });
  it('endpoint.json', () => {
    const ep = P.MessengerEndpoint.parse({
      urls: [`https://203.0.113.7:${P.DEFAULT_EXTERNAL_PORT}`, 'https://192.168.0.10:8443'],
      tls: { mode: 'pinned', ca_pem: ['-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n'] },
      updated_at: TS,
    });
    expect(ep.tls.mode).toBe('pinned');
    expect(P.MessengerEndpoint.safeParse({ urls: ['http://203.0.113.7:8443'], tls: { mode: 'public' }, updated_at: TS }).success).toBe(false);
    expect(P.MessengerEndpoint.safeParse({ urls: ['https://203.0.113.7:8443/x'], tls: { mode: 'public' }, updated_at: TS }).success).toBe(false);
  });
  it('session token pattern', () => {
    expect(('token fm_sess_' + 'AbCdEfGhIjKlMnOpQrStUv end').replace(P.SESSION_TOKEN_RE, '[redacted]')).toBe('token [redacted] end');
  });
});

describe('idempotency vectors (Rust transport must match)', () => {
  it('canonical sorts keys and drops undefined', () => {
    expect(P.canonical({ b: 1, a: [true, null, 'x'], c: undefined })).toBe('{"a":[true,null,"x"],"b":1}');
  });
  it('input hash text and value', () => {
    const input = { params: { channel_id: 12 }, body: { body: '안녕', thread_root_id: null, file_ids: [] } };
    expect(P.inputHashText('messages.send', input)).toBe(
      'messages.send\n{"body":{"body":"안녕","file_ids":[],"thread_root_id":null},"params":{"channel_id":12},"query":{}}',
    );
    expect(computeInputHash('messages.send', input)).toMatchInlineSnapshot(`"9fa2fe646fa66d15dbb05c8b1ee353cf6aaec3adedc9a7f92d3288826b356eb0"`);
  });
  it('file id from request id is a stable v5 uuid', () => {
    const id = fileIdFromRequestId('8E0F7A1C-0000-4000-8000-000000000001');
    expect(id).toBe(fileIdFromRequestId('8e0f7a1c-0000-4000-8000-000000000001'));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id).toMatchInlineSnapshot(`"d21e3401-30fd-5e81-8062-ebbe8c1eac4e"`);
  });
});
