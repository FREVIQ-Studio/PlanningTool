// FolioServer 실시간(/realtime/v1, 설계 4.5)을 실제 supabase-js(realtime-js)로 확인한다.
// 선택 시험: FOLIO_TEST_PG_URL과 FOLIO_POSTGREST_BIN이 있을 때만 돈다.
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RT_LIMITS } from '../src/realtime/hub';
import { ADMIN, HAVE_NATIVE, startNative, type NativeEnv } from './native-env';

const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe.skipIf(!HAVE_NATIVE)('FolioServer 실시간', () => {
  let env: NativeEnv;
  let user: Awaited<ReturnType<NativeEnv['user']>>;
  const channels: [SupabaseClient, RealtimeChannel][] = [];

  beforeAll(async () => {
    env = await startNative('r', 13303);
    user = await env.user('rt@folio.test', 'editor', '실시간');
  }, 180_000);

  afterAll(async () => {
    for (const [sb, ch] of channels) await sb.removeChannel(ch).catch(() => {});
    await env?.close();
  });

  const insert = (n = 1) => env.owner.query(`insert into public.change_log (entity_type, entity_id, action, summary)
    select 'item', '1', 'update', '실시간 시험' from generate_series(1, $1::int)`, [n]);

  /** 앱(notificationReads.ts)과 같은 구독 */
  const subscribe = (sb: SupabaseClient, name: string, table = 'change_log') => {
    const got: unknown[] = [];
    const statuses: string[] = [];
    const ch = sb.channel(name)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table }, (p) => got.push(p))
      .subscribe((s) => statuses.push(s));
    channels.push([sb, ch]);
    return { ch, got, statuses };
  };

  it('앱과 같은 구독이 SUBSCRIBED가 되고, change_log INSERT마다 신호(내용 없음)가 온다', async () => {
    const s = subscribe(user.sb, `change-log:${user.id}`);
    await until(() => s.statuses.includes('SUBSCRIBED'));
    await insert(1);
    await until(() => s.got.length >= 1);
    expect(s.got[0]).toMatchObject({ eventType: 'INSERT', schema: 'public', table: 'change_log', new: {} });
    // 한 문장 여러 행, 빠른 여러 문장은 모아서 적게 보낸다
    const before = s.got.length;
    await insert(5);
    await insert(1);
    await until(() => s.got.length > before);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.got.length - before).toBeLessThanOrEqual(2);
  });

  it('예전 직렬화(vsn 1.0.0)도 된다', async () => {
    const sb = createClient(env.base, env.anonKey, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { vsn: '1.0.0' } as never });
    const { error } = await sb.auth.signInWithPassword({ email: 'rt@folio.test', password: 'pass-1234' });
    expect(error).toBeNull();
    const s = subscribe(sb, 'v1-ch');
    await until(() => s.statuses.includes('SUBSCRIBED'));
    const n = s.got.length;
    await insert(1);
    await until(() => s.got.length > n);
  });

  it('로그인 안 한 구독, 다른 표, 필터 있는 구독은 거절된다', async () => {
    const anon = subscribe(env.client(), 'anon-ch');
    await until(() => anon.statuses.includes('CHANNEL_ERROR'));
    const other = subscribe(user.sb, 'other-ch', 'profiles');
    await until(() => other.statuses.includes('CHANNEL_ERROR'));
    const sb = user.sb;
    const st: string[] = [];
    const ch = sb.channel('filtered').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'change_log', filter: 'id=eq.1' }, () => {}).subscribe((x) => st.push(x));
    channels.push([sb, ch]);
    await until(() => st.includes('CHANNEL_ERROR'));
  });

  it('apikey 없는 WebSocket과 허용하지 않은 Origin은 업그레이드되지 않는다', async () => {
    const tryWs = (url: string, headers?: Record<string, string>) => new Promise<string>((resolve) => {
      // Node WebSocket은 헤더를 못 넣으므로 원시 HTTP 업그레이드로 확인한다
      const u = new URL(url);
      import('node:http').then(({ request }) => {
        const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers: {
          connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers,
        } });
        req.on('upgrade', (res, socket) => { socket.destroy(); resolve(String(res.statusCode)); });
        req.on('response', (res) => resolve(String(res.statusCode)));
        req.on('error', () => resolve('error'));
        req.end();
      });
    });
    const base = env.base.replace('http', 'ws');
    expect(await tryWs(`${env.base}/realtime/v1/websocket?vsn=2.0.0`)).toBe('401');
    expect(await tryWs(`${env.base}/realtime/v1/websocket?vsn=2.0.0&apikey=${env.anonKey}`, { origin: 'https://evil.example' })).toBe('403');
    expect(await tryWs(`${env.base}/realtime/v1/websocket?vsn=2.0.0&apikey=${env.anonKey}`, { origin: 'http://tauri.localhost' })).toBe('101');
    expect(base.startsWith('ws')).toBe(true);
  });

  it('공개 키만으로 연결을 채우지 못한다: 주소별 상한, 채널에 들어오지 않은 연결은 닫힌다', async () => {
    const { request } = await import('node:http');
    const open = (ip: string) => new Promise<{ status: string; socket?: import('node:stream').Duplex }>((resolve) => {
      const u = new URL(`${env.base}/realtime/v1/websocket?vsn=2.0.0&apikey=${env.anonKey}`);
      const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers: {
        connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'x-forwarded-for': ip,
      } });
      req.on('upgrade', (res, socket) => { socket.resume(); socket.on('error', () => {}); resolve({ status: String(res.statusCode), socket }); });
      req.on('response', (res) => resolve({ status: String(res.statusCode) }));
      req.on('error', () => resolve({ status: 'error' }));
      req.end();
    });
    const saved = { ...RT_LIMITS };
    RT_LIMITS.maxPerIp = 3;
    RT_LIMITS.joinDeadlineMs = 0;
    const held: import('node:stream').Duplex[] = [];
    try {
      for (let i = 0; i < 3; i++) {
        const r = await open('198.51.100.7');
        expect(r.status).toBe('101');
        held.push(r.socket!);
      }
      expect((await open('198.51.100.7')).status).toBe('503');
      const other = await open('198.51.100.8');
      expect(other.status).toBe('101');
      held.push(other.socket!);
      // 채널에 들어오지 않은 연결은 다음 점검(15초 주기)에서 닫힌다
      await until(() => held.every((s) => s.destroyed || s.readableEnded), 20_000);
    } finally {
      Object.assign(RT_LIMITS, saved);
      for (const s of held) s.destroy();
    }
  }, 30_000);

  it('로그아웃·차단으로 세션이 없어지면 토큰이 살아 있어도 다음 점검에서 채널이 끊긴다', async () => {
    const gone = await env.user('rt3@folio.test', 'editor', '실시간3');
    const s = subscribe(gone.sb, `change-log:${gone.id}`);
    await until(() => s.statuses.includes('SUBSCRIBED'));
    await env.owner.query(`delete from auth.sessions where user_id = $1`, [gone.id]);
    await until(() => s.statuses.includes('CHANNEL_ERROR'), 20_000);
    const n = s.got.length;
    await insert(1);
    await new Promise((r) => setTimeout(r, 500));
    expect(s.got.length).toBe(n);
  }, 30_000);

  it('토큰을 갱신해도 계속 받고, 틀린 토큰으로 바꾸면 채널이 오류가 난다', async () => {
    const other = await env.user('rt2@folio.test', 'editor', '실시간2');
    const s = subscribe(other.sb, `change-log:${other.id}`);
    await until(() => s.statuses.includes('SUBSCRIBED'));
    const r = await other.sb.auth.refreshSession();
    expect(r.error).toBeNull();
    await other.sb.realtime.setAuth(r.data.session!.access_token);
    const n = s.got.length;
    await insert(1);
    await until(() => s.got.length > n);
    await other.sb.realtime.setAuth('not-a-token');
    await until(() => s.statuses.includes('CHANNEL_ERROR'));
  });

  it('DB 수신 연결이 끊기면 다시 붙고, 그 뒤 변경도 온다', async () => {
    const s = subscribe(user.sb, 'reconnect-db');
    await until(() => s.statuses.includes('SUBSCRIBED'));
    const root = new pg.Client({ connectionString: ADMIN });
    await root.connect();
    await root.query(`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'folio-server-realtime'`);
    await root.end();
    const n = s.got.length;
    // 다시 붙으면 따라잡기 신호를 한 번 보낸다
    await until(() => s.got.length > n, 8000);
    const m = s.got.length;
    await insert(1);
    await until(() => s.got.length > m, 8000);
  });

  it('서버가 연결을 모두 끊어도(재시작) 클라이언트가 다시 붙어 구독한다', async () => {
    const s = subscribe(user.sb, 'reconnect-ws');
    await until(() => s.statuses.includes('SUBSCRIBED'));
    const before = s.statuses.length;
    env.srv.realtime.disconnectAll();
    // 다른 연결이 먼저 붙을 수 있으므로 이 채널이 다시 SUBSCRIBED가 될 때까지 기다린다
    await until(() => s.statuses.slice(before).includes('SUBSCRIBED'), 15_000);
    const n = s.got.length;
    await insert(1);
    await until(() => s.got.length > n, 10_000);
  }, 30_000);
});
