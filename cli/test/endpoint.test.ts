// @vitest-environment node
// 서버 PC의 Folio 서버에 붙는 pt (docs/design/folio-server-design.md 4.7)
// - 연결 정보(endpoint.json)의 루트 인증서만 믿는다. 다른 CA는 거절한다.
// - 둘째 주소(같은 망 주소)로 붙어도 인증서 이름과 Host는 첫 주소 것이다.
// - pt auth login --endpoint로 로그인하고, 이후 명령이 같은 연결 정보로 간다(실제 bin → HTTPS 앞단 → PGlite PostgREST 흉내).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:https';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { http, registerEndpoint, httpBytes } from '../src/core/http';
import { ensureBuilt, makeHome, runPt } from './helpers';
import { findOpenssl, makeCa, type TestCa } from './messenger/certs';
// @ts-expect-error 타입 없는 mjs
import { startLite } from '../../scripts/lite/postgrest-lite.mjs';

const openssl = findOpenssl();
const home = makeHome();
let good: TestCa;
let otherCa = '';
let echo: Server;
let echoPort = 0;
let front: Server;
let frontPort = 0;
let lite: any;
let user: { id: string; email: string; password: string };

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
const close = (s?: Server) => new Promise<void>((r) => (s ? s.close(() => r()) : r()));

beforeAll(async () => {
  if (!openssl) return;
  ensureBuilt();
  good = makeCa(openssl, home.dir, 'good');
  otherCa = makeCa(openssl, home.dir, 'other', false).caPem;
  // 받은 요청을 JSON으로 돌려주는 서버
  echo = createServer({ cert: good.leafPem, key: good.leafKey }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d: Buffer) => chunks.push(d));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ method: req.method, url: req.url, host: req.headers.host, body: Buffer.concat(chunks).toString('utf8') }));
    });
  });
  echoPort = await listen(echo);
  // PGlite PostgREST 흉내 앞의 HTTPS(서버 PC의 Caddy 역할)
  lite = await startLite({});
  user = await lite.createUser('ep_user', { role: 'editor' });
  const upstream = new URL(lite.url);
  front = createServer({ cert: good.leafPem, key: good.leafKey }, (req, res) => {
    const up = httpRequest({ hostname: upstream.hostname, port: upstream.port, path: req.url, method: req.method, headers: { ...req.headers, host: upstream.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  frontPort = await listen(front);
}, 180_000);
afterAll(async () => { await close(echo); await close(front); await lite?.close(); home.cleanup(); });

describe.skipIf(!openssl)('고정 CA 연결 (http.ts)', () => {
  it('등록한 루트 인증서로 보내고 본문·Host를 그대로 전한다', async () => {
    const origin = `https://127.0.0.1:${echoPort}`;
    registerEndpoint(origin, { urls: [origin], tls: { mode: 'pinned', ca_pem: [good.caPem] } });
    const r = await http(origin, '/rest/v1/rpc/f?x=1', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ method: 'POST', url: '/rest/v1/rpc/f?x=1', host: `127.0.0.1:${echoPort}`, body: '{"a":1}' });
    const b = await httpBytes(origin, '/storage/v1/object/a', { body: new Uint8Array([1, 2, 3]), method: 'PUT' });
    expect(JSON.parse(Buffer.from(b.body).toString()).body).toBe('\u0001\u0002\u0003');
    await expect(http(origin, 'https://evil.example/rest/v1/x')).rejects.toMatchObject({ code: 'USAGE' });
  });

  it('다른 CA로 서명한 서버는 거절한다', async () => {
    const origin = `https://127.0.0.1:${echoPort}`;
    // 같은 원본에 다른 CA를 등록한다(나중 등록이 이긴다)
    registerEndpoint(origin, { urls: [origin], tls: { mode: 'pinned', ca_pem: [otherCa] } });
    await expect(http(origin, '/rest/v1/x')).rejects.toMatchObject({ code: 'NETWORK', reason: 'tls' });
  });

  it('첫 주소에 닿지 않으면 같은 망 주소로 붙되 인증서 이름·Host는 첫 주소 것이다', async () => {
    // 첫 주소: 닫힌 포트(127.0.0.1). 둘째: localhost로 같은 서버. 인증서는 IP:127.0.0.1에만 맞다
    const closed = createServer({});
    const deadPort = await listen(closed);
    await close(closed);
    const primary = `https://127.0.0.1:${deadPort}`;
    registerEndpoint(primary, { urls: [primary, `https://localhost:${echoPort}`], tls: { mode: 'pinned', ca_pem: [good.caPem] } });
    const r = await http(primary, '/auth/v1/user');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toMatchObject({ url: '/auth/v1/user', host: `127.0.0.1:${deadPort}` });
  }, 30_000);
});

describe.skipIf(!openssl)('pt auth login --endpoint', () => {
  const env = { ...home.env, PT_AGENT: 'e2e-endpoint' };
  const epFile = (name: string, ca: string) => {
    const p = join(home.dir, name);
    writeFileSync(p, '﻿' + JSON.stringify({ urls: [`https://127.0.0.1:${frontPort}`], tls: { mode: 'pinned', ca_pem: [ca] }, updated_at: new Date().toISOString() }));
    return p;
  };

  it('연결 정보로 로그인하고 이후 명령도 고정 CA로 간다', async () => {
    const login = await runPt(env, ['--profile', 'srv', 'auth', 'login', '--endpoint', epFile('ep.json', good.caPem), '--key', lite.key, '--email', user.email, '--password-stdin'], { stdin: user.password + '\n' });
    expect(login.out?.ok, login.stdout + login.stderr).toBe(true);
    expect(login.out.data.server).toBe(`127.0.0.1:${frontPort}`);
    const who = await runPt(env, ['--profile', 'srv', 'auth', 'whoami']);
    expect(who.out?.ok, who.stdout + who.stderr).toBe(true);
    expect(who.out.data.id).toBe(user.id);
  }, 60_000);

  it('다른 CA의 연결 정보는 거절하고, 형식이 틀리면 USAGE', async () => {
    const bad = await runPt(env, ['--profile', 'bad', 'auth', 'login', '--endpoint', epFile('bad.json', otherCa), '--key', lite.key, '--email', user.email, '--password-stdin'], { stdin: user.password + '\n' });
    expect(bad.out?.ok).toBe(false);
    expect(bad.out.error.code).toBe('NETWORK');
    const p = join(home.dir, 'broken.json');
    writeFileSync(p, JSON.stringify({ urls: ['http://127.0.0.1:1'], tls: { mode: 'public' }, updated_at: 'x' }));
    const broken = await runPt(env, ['--profile', 'b2', 'auth', 'login', '--endpoint', p, '--key', lite.key]);
    expect(broken.out.error.code).toBe('USAGE');
    const both = await runPt(env, ['--profile', 'b3', 'auth', 'login', '--endpoint', epFile('ep2.json', good.caPem), '--url', lite.url, '--key', lite.key]);
    expect(both.out.error.code).toBe('USAGE');
  }, 60_000);
});
