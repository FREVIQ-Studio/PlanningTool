// @vitest-environment node
// 설치된 진짜 메신저 서버에 붙는 pt chat e2e (선택 시험). 기본 `vitest run`에서는 건너뛴다.
//
//   FOLIO_LIVE_ENDPOINT=<endpoint.json>      설치가 만든 연결 정보(C:\FolioMessenger\endpoint.json 사본)
//   FOLIO_LIVE_TICKET_KEY=<ticket.json>      시험용 티켓 키 {kid, aud, private_pkcs8_pem} — 서버 defaults.json의 공개 키와 짝
//   FOLIO_LIVE_RESTART=<명령>                (선택) 메신저 서버를 다시 시작하는 명령. 있으면 1012 → resume 시험을 한다
//
// Supabase 대신 PGlite PostgREST-lite(실제 마이그레이션 전부)를 쓰고, messenger-ticket은 실제 함수 코드
// (supabase/functions/messenger-ticket/handler.ts)를 그대로 불러 시험용 키로 서명한다. 원격 Supabase는 건드리지 않는다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { join } from 'node:path';
import { ensureBuilt, makeHome, runPt } from './helpers';
import { createSigner, handleTicket } from '../../supabase/functions/messenger-ticket/handler';
import { FrameParser, OP, encodeFrame } from '../../messenger/server/src/realtime/wsframe';
// @ts-expect-error 타입 없는 mjs
import { startLite } from '../../scripts/lite/postgrest-lite.mjs';

const EP_FILE = process.env.FOLIO_LIVE_ENDPOINT;
const KEY_FILE = process.env.FOLIO_LIVE_TICKET_KEY;
const RESTART = process.env.FOLIO_LIVE_RESTART;
const live = !!(EP_FILE && KEY_FILE);

const run = randomBytes(3).toString('hex');
let lite: any;
let ep: { urls: string[]; tls: { mode: string; ca_pem: string[] } };
let key: { kid: string; aud: string; private_pkcs8_pem: string };
const home = makeHome();
const env = { ...home.env, PT_AGENT: 'live-e2e' };
const U: Record<string, { id: string; email: string; password: string }> = {};
const pt = (profile: string, args: string[], stdin?: string) => runPt(env, ['--profile', profile, ...args], { stdin });
const ok = (r: { code: number; stdout: string; stderr: string }) => expect(r.code, r.stdout + r.stderr).toBe(0);
const file = (name: string, data: string | Buffer) => { const p = join(home.dir, name); writeFileSync(p, data); return p; };
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

// ── 진짜 서버에 직접(HTTPS·WSS, 등록된 루트만 믿는다) ─────────────
function api(method: string, path: string, token: string | null, body?: unknown): Promise<{ status: number; json: any }> {
  const u = new URL(path, ep.urls[0]);
  const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: u.hostname, port: u.port, path: u.pathname + u.search, method, ca: ep.tls.ca_pem,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString('utf8'); let j: any = null; try { j = JSON.parse(t); } catch { j = t; } resolve({ status: res.statusCode ?? 0, json: j }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function liteAccessToken(who: string): Promise<string> {
  const r = await fetch(`${lite.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: lite.key, 'content-type': 'application/json' }, body: JSON.stringify({ email: U[who].email, password: U[who].password }) });
  return (await r.json()).access_token;
}

/** 앱과 같은 길: Supabase 세션 → messenger-ticket → /v1/auth/ticket */
async function sessionFor(who: string): Promise<{ token: string; epoch: string }> {
  const at = await liteAccessToken(who);
  const t = await (await fetch(`${lite.url}/functions/v1/messenger-ticket`, { method: 'POST', headers: { apikey: lite.key, authorization: `Bearer ${at}`, 'content-type': 'application/json' }, body: '{}' })).json();
  const r = await api('POST', '/v1/auth/ticket', null, { ticket: t.ticket, directory: t.directory, client: { kind: 'app', version: '0.6.0', agent: null } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return { token: r.json.session_token, epoch: r.json.epoch };
}

class Wss {
  frames: any[] = [];
  closed: { code: number; reason: string } | null = null;
  private sock!: TLSSocket;
  private wakers: (() => void)[] = [];
  static open(): Promise<Wss> {
    const c = new Wss();
    const u = new URL(ep.urls[0]);
    return new Promise((resolve, reject) => {
      const s = tlsConnect({ host: u.hostname, port: Number(u.port), ca: ep.tls.ca_pem }, () => {
        s.write(`GET /v1/ws HTTP/1.1\r\nHost: ${u.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`);
      });
      c.sock = s;
      let head = Buffer.alloc(0);
      let upgraded = false;
      const parser = new FrameParser({
        onText: (t: string) => { const f = JSON.parse(t); if (f.t === 'ping') c.send({ t: 'pong' }); c.frames.push(f); c.wake(); },
        onClose: (code: number, reason: string) => { c.closed = { code, reason }; c.wake(); s.end(); },
        onError: (code: number, reason: string) => { c.closed = { code, reason }; c.wake(); },
      }, 10 * 1024 * 1024, false);
      s.on('data', (d: Buffer) => {
        if (upgraded) return parser.push(d);
        head = Buffer.concat([head, d]);
        const i = head.indexOf('\r\n\r\n');
        if (i < 0) return;
        const status = head.subarray(0, i).toString('latin1');
        if (!/^HTTP\/1\.1 101/.test(status)) return reject(new Error(status));
        upgraded = true;
        resolve(c);
        if (head.length > i + 4) parser.push(head.subarray(i + 4));
      });
      s.on('close', () => { if (!c.closed) c.closed = { code: 1006, reason: 'closed' }; c.wake(); });
      s.on('error', (e) => { if (!upgraded) reject(e); });
    });
  }
  private wake() { const w = this.wakers; this.wakers = []; w.forEach((f) => f()); }
  send(o: unknown) { this.sock.write(encodeFrame(OP.TEXT, Buffer.from(JSON.stringify(o)), true)); }
  hello(token: string, resume: { epoch: string; last_event_id: number } | null) { this.send({ t: 'hello', v: 1, token, resume, client: { kind: 'app', version: '0.6.0', agent: null } }); }
  async waitFor(pred: (f: any) => boolean, ms = 10_000): Promise<any> {
    const end = Date.now() + ms;
    for (;;) {
      const f = this.frames.find(pred);
      if (f) return f;
      if (this.closed) throw new Error(`closed ${this.closed.code} ${this.closed.reason}`);
      if (Date.now() > end) throw new Error(`timeout; frames ${JSON.stringify(this.frames.map((x) => x.t))}`);
      await new Promise<void>((r) => { const t = setTimeout(r, end - Date.now()); this.wakers.push(() => { clearTimeout(t); r(); }); });
    }
  }
  async waitClose(ms = 30_000) { const end = Date.now() + ms; while (!this.closed && Date.now() < end) await new Promise<void>((r) => { const t = setTimeout(r, 200); this.wakers.push(() => { clearTimeout(t); r(); }); }); return this.closed; }
  lastEventId() { return Math.max(0, ...this.frames.filter((f) => typeof f.id === 'number').map((f) => f.id)); }
  close() { try { this.sock.destroy(); } catch { /* */ } }
}

beforeAll(async () => {
  if (!live) return;
  ensureBuilt();
  ep = JSON.parse(readFileSync(EP_FILE!, 'utf8'));
  key = JSON.parse(readFileSync(KEY_FILE!, 'utf8'));
  const signer = await createSigner(key.private_pkcs8_pem, key.kid);
  lite = await startLite({
    edges: {
      // 실제 Edge Function 처리(handler.ts) + 실제 RPC app_messenger_ticket_check(service 역할처럼 직접 부른다)
      'messenger-ticket': async ({ uid, sql }: { uid: string; sql: (q: string, p?: unknown[]) => Promise<{ rows: any[] }> }) => {
        const res = await handleTicket(new Request('http://edge/messenger-ticket', { method: 'POST', headers: { authorization: 'Bearer lite' } }), {
          signer, aud: key.aud,
          getCaller: async () => ({ id: uid }),
          rpc: async (_fn, args) => {
            try { return { data: (await sql('select public.app_messenger_ticket_check($1::uuid) as r', [args.p_actor])).rows[0].r, error: null }; } catch (e: any) { return { data: null, error: { code: e.code, message: e.message } }; }
          },
        });
        const body = await res.json();
        if (res.status !== 200) throw Object.assign(new Error(body.message), { status: res.status, code: body.code });
        return body;
      },
    },
  });
  U.adm = await lite.createUser(`l${run}_adm`, { role: 'admin' });
  U.ed = await lite.createUser(`l${run}_ed`, { role: 'editor' });
  U.vw = await lite.createUser(`l${run}_vw`, { role: 'viewer' });
  U.ai = await lite.createUser(`l${run}_ai`, { status: 'pending' });
  for (const w of ['adm', 'ed', 'vw']) ok(await pt(w, ['auth', 'login', '--url', lite.url, '--key', lite.key, '--email', U[w].email, '--password-stdin'], U[w].password + '\n'));
  ok(await pt('adm', ['admin', 'user', 'approve', '--user', U.ai.id, '--role', 'ai_drafter', '--delegate', U.ed.id, '--yes', '--reason', 'live AI']));
  ok(await pt('ai', ['auth', 'login', '--url', lite.url, '--key', lite.key, '--email', U.ai.email, '--password-stdin'], U.ai.password + '\n'));
}, 240_000);
afterAll(async () => { await lite?.close(); home.cleanup(); });

describe.skipIf(!live)('pt chat ↔ 설치된 메신저 서버', () => {
  let msg = 0;
  const chName = `live-${run}`;

  it('관리자 등록: endpoint.json을 시험(TLS·티켓)하고 app_meta에 넣는다, features.messenger를 켠다', async () => {
    let r = await pt('ed', ['admin', 'messenger', 'set', '--file', EP_FILE!, '--yes', '--reason', '편집자']);
    expect(r.code, r.stdout).toBe(4);
    r = await pt('adm', ['admin', 'messenger', 'set', '--file', EP_FILE!, '--yes', '--reason', '설치 시험']);
    ok(r);
    expect(r.out.data.test).toMatchObject({ reachable: true, tls: true, auth: true, aud: key.aud });
    console.log('[live] server', r.out.data.test.server_version, ep.urls[0]);
    ok(await pt('adm', ['admin', 'meta', 'set', '--feature', 'messenger=true', '--yes', '--reason', '메신저 켜기']));
    r = await pt('vw', ['admin', 'meta', 'get']);
    expect(r.out.data.features.messenger).toBe(true);
    expect(r.out.data.messenger_endpoint.urls).toEqual(ep.urls);
  }, 120_000);

  it('로그인·채널·멘션·스레드·편집·반응·검색·삭제', async () => {
    let r = await pt('ed', ['chat', 'status']);
    ok(r);
    expect(r.out.data.session.user.id).toBe(U.ed.id);
    r = await pt('vw', ['chat', 'channel', 'create', `${chName}-vw`]);
    expect(r.code, r.stdout).toBe(4); // viewer는 채널을 못 만든다
    r = await pt('ed', ['chat', 'channel', 'create', chName, '--topic', '설치 시험']);
    ok(r);
    expect(r.out.data.channel.id).toBeGreaterThan(0);
    ok(await pt('vw', ['chat', 'channel', 'join', `#${chName}`]));
    r = await pt('ed', ['chat', 'send', chName, '--body', `설치 시험 ${run} 확인 부탁`, '--mention', `l${run}_vw`]);
    ok(r);
    msg = r.out.data.message.id;
    expect(r.out.data.message.mentions).toEqual([{ kind: 'user', target: U.vw.id }]);
    r = await pt('vw', ['chat', 'inbox']);
    ok(r);
    expect(JSON.stringify(r.out.data)).toContain(String(msg));
    r = await pt('vw', ['chat', 'reply', `MSG-${msg}`, '--body', '확인했습니다']);
    ok(r);
    expect(r.out.data.message.thread_root_id).toBe(msg);
    r = await pt('ed', ['chat', 'thread', 'get', String(msg)]);
    ok(r);
    expect(JSON.stringify(r.out.data)).toContain('확인했습니다');
    r = await pt('vw', ['chat', 'edit', String(msg), '--body', '남의 글']);
    expect(r.code).not.toBe(0);
    r = await pt('ed', ['chat', 'edit', String(msg), '--body', `설치 시험 ${run} 다시 확인 부탁`]);
    ok(r);
    ok(await pt('vw', ['chat', 'react', 'add', String(msg), '👍']));
    r = await pt('ed', ['chat', 'read', chName]);
    expect(JSON.stringify(r.out.data)).toContain('👍');
    ok(await pt('vw', ['chat', 'react', 'rm', String(msg), '👍']));
    r = await pt('vw', ['chat', 'search', `${run} 다시`]);
    ok(r);
    expect(JSON.stringify(r.out.data)).toContain(String(msg));
    const tmp = await pt('ed', ['chat', 'send', chName, '--body', '지울 글']);
    ok(tmp);
    expect((await pt('vw', ['chat', 'delete', String(tmp.out.data.message.id)])).code).not.toBe(0);
    ok(await pt('ed', ['chat', 'delete', `MSG-${tmp.out.data.message.id}`]));
    r = await pt('ed', ['chat', 'unread']);
    ok(r);
    ok(await pt('vw', ['chat', 'mark-read', chName]));
  }, 180_000);

  it('DM과 AI(위임 편집자, chat.write 자동 부여)', async () => {
    let r = await pt('ed', ['chat', 'send', `@l${run}_vw`, '--body', '비밀 이야기']);
    ok(r);
    r = await pt('vw', ['chat', 'read', `@l${run}_ed`, '--include-dm']);
    ok(r);
    expect(JSON.stringify(r.out.data)).toContain('비밀 이야기');
    r = await pt('vw', ['chat', 'search', '비밀 이야기']);
    expect(JSON.stringify(r.out.data)).not.toContain('비밀 이야기'); // DM은 --include-dm 없이는 빠진다
    r = await pt('ai', ['chat', 'channel', 'join', chName]);
    ok(r);
    r = await pt('ai', ['chat', 'send', chName, '--body', 'AI가 정리했습니다']);
    ok(r);
    expect(r.out.data.message.via).toMatchObject({ route: 'cli', agent: 'live-e2e' });
  }, 120_000);

  it('25MB 첨부를 올리고 받아 해시가 같다, 25MB+1은 거부', async () => {
    const big = randomBytes(25 * 1024 * 1024);
    let r = await pt('ed', ['chat', 'send', chName, '--body', '25MB 첨부', '--attach', file('big.bin', big)]);
    ok(r);
    const f = r.out.data.message.files[0];
    expect(f.size).toBe(big.length);
    const out = join(home.dir, 'big-down.bin');
    ok(await pt('vw', ['chat', 'file', 'get', f.id, '--out', out]));
    expect(sha(readFileSync(out))).toBe(sha(big));
    r = await pt('ed', ['chat', 'file', 'upload', file('big1.bin', Buffer.alloc(25 * 1024 * 1024 + 1, 1))]);
    expect(r.code, r.stdout).not.toBe(0);
  }, 300_000);

  it('실시간: WSS hello → 이벤트, 끊긴 동안의 이벤트를 resume으로 받는다' + (RESTART ? ', 서버 재시작(1012) 뒤 다시 붙는다' : ''), async () => {
    const s = await sessionFor('vw');
    let ws = await Wss.open();
    ws.hello(s.token, null);
    const ready = await ws.waitFor((f) => f.t === 'ready');
    expect(ready.resumed).toBe(false);
    // 처음 붙으면 /v1/sync의 커서로 hello를 다시 보낸다(설계 7.2)
    const sync = await api('GET', '/v1/sync', s.token);
    expect(sync.status).toBe(200);
    ws.frames = [];
    ws.hello(s.token, { epoch: sync.json.epoch, last_event_id: sync.json.sync_event_id });
    expect((await ws.waitFor((f) => f.t === 'ready')).resumed).toBe(true);
    ok(await pt('ed', ['chat', 'send', chName, '--body', `실시간 ${run}`]));
    const live1 = await ws.waitFor((f) => f.t === 'message.created' && f.d.message.body === `실시간 ${run}`);
    const cursor = { epoch: sync.json.epoch, last_event_id: live1.id };
    ws.close();

    // 끊긴 동안 보낸 글은 resume으로 순서대로 온다
    ok(await pt('ed', ['chat', 'send', chName, '--body', `끊긴 동안 ${run}`]));
    ws = await Wss.open();
    ws.hello(s.token, cursor);
    expect((await ws.waitFor((f) => f.t === 'ready')).resumed).toBe(true);
    const missed = await ws.waitFor((f) => f.t === 'message.created' && f.d.message.body === `끊긴 동안 ${run}`);
    expect(missed.id).toBeGreaterThan(cursor.last_event_id);

    if (RESTART) {
      const before = { epoch: cursor.epoch, last_event_id: ws.lastEventId() };
      execSync(RESTART, { stdio: 'ignore', timeout: 180_000 });
      const closed = await ws.waitClose(60_000);
      expect(closed?.code).toBe(1012); // 서버 재시작 알림
      let again: Wss | null = null;
      for (let i = 0; i < 30 && !again; i++) {
        try { again = await Wss.open(); } catch { await new Promise((r) => setTimeout(r, 2000)); }
      }
      expect(again).not.toBeNull();
      again!.hello(s.token, before);
      expect((await again!.waitFor((f) => f.t === 'ready', 15_000)).resumed).toBe(true);
      ok(await pt('ed', ['chat', 'send', chName, '--body', `재시작 뒤 ${run}`]));
      await again!.waitFor((f) => f.t === 'message.created' && f.d.message.body === `재시작 뒤 ${run}`);
      again!.close();
    }
    ws.close();
  }, 400_000);

  it('관리자 통계와 남은 상태', async () => {
    const r = await pt('adm', ['chat', 'admin', 'stats']);
    ok(r);
    console.log('[live] stats', JSON.stringify(r.out.data));
    console.log('[live] run', run, 'channel', chName, 'users', Object.fromEntries(Object.entries(U).map(([k, v]) => [k, v.email])));
  }, 60_000);
});

