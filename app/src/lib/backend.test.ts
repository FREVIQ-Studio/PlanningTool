import { describe, expect, it, vi } from 'vitest';
import { backend, backendOf, makeRelayFetch, makeRelayWebSocket, parseServerEndpoint, relayStarter, toRelay, type RelayInfo } from './backend';

const ca = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----';
const endpoint = { urls: ['https://203.0.113.5:8443'], tls: { mode: 'pinned' as const, ca_pem: [ca] }, updated_at: '2026-12-12T00:00:00Z' };
const origin = 'https://203.0.113.5:8443';
const info: RelayInfo = { port: 5000, http_base: 'http://127.0.0.1:5000/s3cret', ws_base: 'ws://127.0.0.1:5000/s3cret' };

describe('백엔드 고르기 (Folio 서버 설계 4.6)', () => {
  it('기본은 cloud다(시험 빌드에는 스위치가 없다)', () => {
    expect(backend).toBe('cloud');
    expect(backendOf(undefined)).toBe('cloud');
    expect(backendOf('server')).toBe('server');
  });

  it('빌드에 넣은 연결 정보를 검사한다', () => {
    expect(parseServerEndpoint(JSON.stringify(endpoint))).toEqual(endpoint);
    expect(parseServerEndpoint(undefined)).toBeNull();
    expect(parseServerEndpoint('{')).toBeNull();
    expect(parseServerEndpoint(JSON.stringify({ ...endpoint, urls: ['http://203.0.113.5:8443'] }))).toBeNull();
  });

  it('Folio 경로만 중계 주소로 바꾼다', () => {
    expect(toRelay(`${origin}/rest/v1/builds?select=id`, origin, info.http_base)).toBe('http://127.0.0.1:5000/s3cret/rest/v1/builds?select=id');
    expect(toRelay(`${origin}/auth/v1/token?grant_type=password`, origin, info.http_base)).toBe('http://127.0.0.1:5000/s3cret/auth/v1/token?grant_type=password');
    expect(toRelay(`${origin}/functions/v1`, origin, info.http_base)).toBe('http://127.0.0.1:5000/s3cret/functions/v1');
    expect(toRelay(`${origin}/v1/sync`, origin, info.http_base)).toBeNull();
    expect(toRelay(`${origin}/rest/v10`, origin, info.http_base)).toBeNull();
    expect(toRelay('https://evil.example/rest/v1/x', origin, info.http_base)).toBeNull();
    expect(toRelay(`${origin}.evil.example/rest/v1/x`, origin, info.http_base)).toBeNull();
  });

  it('연결 정보가 없으면 빌드 값을 등록하고 중계를 한 번만 띄운다', async () => {
    const deps = { getEndpoint: vi.fn().mockResolvedValue(null), setEndpoint: vi.fn().mockResolvedValue({}), relay: vi.fn().mockResolvedValue(info) };
    const s = relayStarter(endpoint, deps);
    expect(s.now()).toBeNull();
    const [a, b] = await Promise.all([s.ensure(), s.ensure()]);
    expect(a).toBe(info);
    expect(b).toBe(info);
    await s.ensure();
    expect(deps.setEndpoint).toHaveBeenCalledWith(endpoint);
    expect(deps.relay).toHaveBeenCalledTimes(1);
    expect(s.now()).toBe(info);
  });

  it('이 PC에 기억한 연결 정보(가져온 endpoint.json)가 있으면 덮지 않는다', async () => {
    const deps = { getEndpoint: vi.fn().mockResolvedValue({ ...endpoint, urls: ['https://198.51.100.7:8443'] }), setEndpoint: vi.fn(), relay: vi.fn().mockResolvedValue(info) };
    await relayStarter(endpoint, deps).ensure();
    expect(deps.setEndpoint).not.toHaveBeenCalled();
  });

  it('실패하면 다음 호출이 다시 시도한다', async () => {
    const deps = { getEndpoint: vi.fn().mockResolvedValue(endpoint), setEndpoint: vi.fn(), relay: vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(info) };
    const s = relayStarter(endpoint, deps);
    await expect(s.ensure()).rejects.toThrow('x');
    await expect(s.ensure()).resolves.toBe(info);
    await expect(relayStarter(null, { ...deps, getEndpoint: vi.fn().mockResolvedValue(null) }).ensure()).rejects.toThrow('연결 정보');
  });

  it('fetch는 중계 주소로 보내고 다른 곳으로는 보내지 않는다', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    try {
      const f = makeRelayFetch(origin, async () => info);
      await f(`${origin}/rest/v1/rpc/x`, { method: 'POST', body: '{}' });
      expect(spy).toHaveBeenCalledWith('http://127.0.0.1:5000/s3cret/rest/v1/rpc/x', { method: 'POST', body: '{}' });
      await f(new URL(`${origin}/storage/v1/object/a/b`));
      expect(spy).toHaveBeenLastCalledWith('http://127.0.0.1:5000/s3cret/storage/v1/object/a/b', undefined);
      await expect(f('https://evil.example/rest/v1/x')).rejects.toThrow(TypeError);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('실시간 WebSocket 주소를 중계로 바꾼다', () => {
    const seen: string[] = [];
    class FakeWs { constructor(url: string) { seen.push(url); } }
    const orig = globalThis.WebSocket;
    (globalThis as { WebSocket: unknown }).WebSocket = FakeWs;
    try {
      const Ws = makeRelayWebSocket(origin, () => info);
      new Ws('wss://203.0.113.5:8443/realtime/v1/websocket?apikey=k&vsn=1.0.0');
      expect(seen).toEqual(['ws://127.0.0.1:5000/s3cret/realtime/v1/websocket?apikey=k&vsn=1.0.0']);
      expect(() => new (makeRelayWebSocket(origin, () => null))('wss://203.0.113.5:8443/realtime/v1/websocket')).toThrow();
      expect(() => new Ws('wss://evil.example/realtime/v1/websocket')).toThrow();
    } finally {
      (globalThis as { WebSocket: unknown }).WebSocket = orig;
    }
  });
});

describe('supabase-js가 중계를 쓴다', () => {
  it('REST·RPC·Auth·Storage·Functions·Realtime이 모두 중계 주소로 간다', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const calls: string[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const sockets: string[] = [];
    class FakeWs { readyState = 0; constructor(url: string) { sockets.push(url); } close() {} send() {} }
    const orig = globalThis.WebSocket;
    (globalThis as { WebSocket: unknown }).WebSocket = FakeWs;
    try {
      const sb = createClient(origin, 'anon', {
        global: { fetch: makeRelayFetch(origin, async () => info) },
        realtime: { transport: makeRelayWebSocket(origin, () => info) },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      await sb.from('builds').select('id');
      await sb.rpc('f', { a: 1 });
      await sb.auth.signInWithPassword({ email: 'a@b.c', password: 'x' });
      await sb.storage.from('docs').download('a/b.png');
      await sb.functions.invoke('messenger-ticket', { body: {} });
      sb.channel('c').subscribe();
      expect(calls.length).toBeGreaterThanOrEqual(5);
      for (const c of calls) expect(c.startsWith('http://127.0.0.1:5000/s3cret/')).toBe(true);
      for (const p of ['/rest/v1/builds', '/rest/v1/rpc/f', '/auth/v1/token', '/storage/v1/object/docs/a/b.png', '/functions/v1/messenger-ticket']) {
        expect(calls.some((c) => c.startsWith(`http://127.0.0.1:5000/s3cret${p}`))).toBe(true);
      }
      expect(sockets.length).toBeGreaterThan(0);
      expect(sockets[0].startsWith('ws://127.0.0.1:5000/s3cret/realtime/v1/websocket?')).toBe(true);
      sb.removeAllChannels();
    } finally {
      spy.mockRestore();
      (globalThis as { WebSocket: unknown }).WebSocket = orig;
    }
  });
});
