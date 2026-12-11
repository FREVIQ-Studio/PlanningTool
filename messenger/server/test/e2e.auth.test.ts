// e2e: 인증 (설계 5.3, 5.4, 4.5, 7.2, 11.3, 14 "인증"·"한도")
import { afterEach, describe, expect, it } from 'vitest';
import { SIGN_CONTEXT, WS_CLOSE } from '@folio/messenger-protocol';
import { AUD, Signer, TestServer, U, WsClient, defaultMembers, member } from './helpers';

let s: TestServer;
afterEach(async () => {
  await s?.stop();
});

describe('tickets', () => {
  it('a ticket cannot be reused, even after a restart', async () => {
    s = await TestServer.start();
    const ticket = s.ticket(U.editor);
    const ok = await s.call('authTicket', { body: { ticket, directory: s.directory(), client: { kind: 'app', version: '0.6.0' } } });
    expect(ok.status).toBe(200);
    const again = await s.call('authTicket', { body: { ticket, directory: s.directory(), client: { kind: 'app', version: '0.6.0' } } });
    expect(again.body.details.reason).toBe('ticket_reused');
    await s.restart();
    const after = await s.call('authTicket', { body: { ticket, directory: s.directory(), client: { kind: 'app', version: '0.6.0' } } });
    expect(after.status).toBe(401);
    expect(after.body.details.reason).toBe('ticket_reused');
  });

  it('rejects expired, wrong-aud, unknown-kid, forged, swapped-context tickets', async () => {
    s = await TestServer.start();
    const body = (ticket: unknown, directory: unknown = s.directory()) => ({ body: { ticket, directory, client: { kind: 'app', version: '0.6.0' } } });
    const old = s.ticket(U.editor, { iat: Math.floor(s.clock.now() / 1000) - 600, exp: Math.floor(s.clock.now() / 1000) - 540 });
    expect((await s.call('authTicket', body(old))).body.details.reason).toBe('ticket_expired');
    expect((await s.call('authTicket', body(s.ticket(U.editor, { aud: 'other' })))).body.details.reason).toBe('aud_mismatch');
    const other = new Signer('k9');
    const iat = Math.floor(s.clock.now() / 1000);
    const foreign = other.blob(SIGN_CONTEXT.ticket, { sub: U.editor, aud: AUD, iat, exp: iat + 60, jti: 'x'.repeat(20) });
    expect((await s.call('authTicket', body(foreign))).body.details.reason).toBe('unknown_key');
    const forged = other.blob(SIGN_CONTEXT.ticket, { sub: U.editor, aud: AUD, iat, exp: iat + 60, jti: 'y'.repeat(20) }, 'k1');
    expect((await s.call('authTicket', body(forged))).body.details.reason).toBe('ticket_invalid');
    // 명부를 티켓 자리에(맥락 문자열이 달라 서명이 맞지 않는다)
    const dirAsTicket = s.signer.blob(SIGN_CONTEXT.directory, { sub: U.editor, aud: AUD, iat, exp: iat + 60, jti: 'z'.repeat(20) });
    expect((await s.call('authTicket', body(dirAsTicket))).body.details.reason).toBe('ticket_invalid');
  });

  it('inactive users get no session; a directory not issued with the ticket is refused', async () => {
    s = await TestServer.start();
    const r = await s.call('authTicket', { body: { ticket: s.ticket(U.disabled), directory: s.directory(), client: { kind: 'app', version: '0.6.0' } } });
    expect(r.status).toBe(401);
    expect(r.body.details.reason).toBe('user_inactive');
    const oldDir = s.directory(defaultMembers(), s.clock.now() - 3600_000);
    const r2 = await s.call('authTicket', { body: { ticket: s.ticket(U.editor), directory: oldDir, client: { kind: 'app', version: '0.6.0' } } });
    expect(r2.body.details.reason).toBe('directory_invalid');
  });

  it('pre-auth body over 16KB is refused', async () => {
    s = await TestServer.start();
    const r = await s.raw('POST', '/v1/auth/ticket', { headers: { 'content-type': 'application/json' }, body: 'x'.repeat(17 * 1024) });
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('body_too_large');
  });
});

describe('directory', () => {
  it('only newer directories apply; disabling revokes sessions and closes sockets with 4003', async () => {
    s = await TestServer.start();
    const { token } = await s.login(U.editor2);
    const { token: adminTok } = await s.login(U.admin);
    const ws = await WsClient.connect(s.port);
    ws.hello(token);
    await ws.waitFor((f) => f.t === 'ready');
    // 관리 동작 뒤 앱이 밀어 넣는 명부: editor2 비활성화
    const disabled = defaultMembers().map((m) => (m.id === U.editor2 ? { ...m, status: 'disabled' as const } : m));
    const r = await s.call('authReverify', { token: adminTok, body: { ticket: s.ticket(U.admin), directory: s.directory(disabled) } });
    expect(r.body.directory_applied).toBe(true);
    expect((await ws.waitClose()).code).toBe(WS_CLOSE.FORBIDDEN);
    const no = await s.call('sync', { token });
    expect(no.status).toBe(401);
    // 오래된(활성) 명부를 다시 보내도 되살아나지 않는다
    const stale = s.signer.blob(SIGN_CONTEXT.directory, { aud: AUD, dir_issued_at: 1, members: defaultMembers() });
    const r2 = await s.call('authReverify', { token: adminTok, body: { ticket: s.ticket(U.admin), directory: stale } });
    expect(r2.status).toBe(401); // 티켓과 함께 발급된 명부가 아님
    const r3 = await s.call('authTicket', { body: { ticket: s.ticket(U.editor2), directory: s.directory(disabled), client: { kind: 'app', version: '0.6.0' } } });
    expect(r3.body.details.reason).toBe('user_inactive');
  });

  it('users missing from the directory are deleted; AI with invalid delegate is cut off', async () => {
    s = await TestServer.start();
    const { token: aiTok } = await s.login(U.ai, { kind: 'cli', version: '0.6.0', agent: 'claude-code' });
    const { token: edTok } = await s.login(U.editor);
    // 위임자(editor)가 viewer로 강등 → AI 위임 무효
    const demoted = defaultMembers().map((m) => (m.id === U.editor ? { ...m, role: 'viewer' as const } : m)).filter((m) => m.id !== U.viewer);
    await s.call('authReverify', { token: edTok, body: { ticket: s.ticket(U.editor), directory: s.directory(demoted) } });
    expect((await s.call('sync', { token: aiTok })).status).toBe(401);
    const users = (await s.call('userList', { token: edTok })).body.users;
    expect(users.find((u: { id: string }) => u.id === U.viewer).deleted).toBe(true);
  });
});

describe('reverify deadlines', () => {
  it('human 2h, AI 30m, admin actions 30m; reverify extends without a new session', async () => {
    s = await TestServer.start();
    const { token: h } = await s.login(U.editor);
    const { token: ai } = await s.login(U.ai, { kind: 'cli', version: '0.6.0', agent: 'x' });
    const { token: adm } = await s.login(U.admin);
    expect((await s.call('adminStats', { token: adm })).status).toBe(200);
    s.clock.advance(31 * 60_000);
    expect((await s.call('sync', { token: ai })).body.details.reason).toBe('reverify_required');
    expect((await s.call('sync', { token: h })).status).toBe(200);
    const st = await s.call('adminStats', { token: adm });
    expect(st.status).toBe(401);
    expect(st.body.details.reason).toBe('reverify_required');
    expect((await s.call('sync', { token: adm })).status).toBe(200); // 보통 대화는 사람 기한
    // 기한이 지난 AI도 재확인은 된다
    const rv = await s.call('authReverify', { token: ai, body: { ticket: s.ticket(U.ai), directory: s.directory() } });
    expect(rv.status).toBe(200);
    expect((await s.call('sync', { token: ai })).status).toBe(200);
    s.clock.advance(90 * 60_000);
    expect((await s.call('sync', { token: h })).body.details.reason).toBe('reverify_required');
  });
});

describe('transport guards', () => {
  it('requests without the proxy secret or with an Origin header are refused', async () => {
    s = await TestServer.start();
    const a = await s.raw('GET', '/healthz', { secret: null });
    expect(a.status).toBe(403);
    expect(a.body.details.reason).toBe('proxy_secret');
    const b = await s.raw('GET', '/healthz', { secret: 'wrong-secret-wrong-secret' });
    expect(b.body.details.reason).toBe('proxy_secret');
    const c = await s.raw('GET', '/healthz', { headers: { origin: 'https://evil.example' } });
    expect(c.status).toBe(403);
    expect(c.body.details.reason).toBe('origin_forbidden');
    expect(c.headers['access-control-allow-origin']).toBeUndefined();
    await expect(WsClient.connect(s.port, { secret: null })).rejects.toMatchObject({ status: 403 });
    await expect(WsClient.connect(s.port, { headers: { origin: 'https://evil.example' } })).rejects.toMatchObject({ status: 403 });
  });

  it('repeated auth failures block that IP only; 15 teammates behind one IP are not blocked', async () => {
    s = await TestServer.start();
    for (let i = 0; i < 21; i++) await s.raw('GET', '/v1/sync', { headers: { authorization: 'Bearer fm_sess_' + 'x'.repeat(30), 'x-real-ip': '198.51.100.9' } });
    const blocked = await s.raw('GET', '/healthz', { headers: { 'x-real-ip': '198.51.100.9' } });
    expect(blocked.status).toBe(403);
    expect(blocked.body.details.reason).toBe('ip_blocked');
    const okOther = await s.raw('GET', '/healthz', { headers: { 'x-real-ip': '198.51.100.10' } });
    expect(okOther.status).toBe(200);
    // 같은 공유기 15명 동시 재연결
    const members = [...defaultMembers()];
    const ids: string[] = [];
    for (let i = 0; i < 15; i++) {
      const id = `f0000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`;
      ids.push(id);
      members.push(member(id));
    }
    s.members = members;
    const tokens = await Promise.all(ids.map(async (id) => (await s.login(id)).token));
    const socks = await Promise.all(tokens.map(() => WsClient.connect(s.port, { ip: '203.0.113.50' }).catch((e) => e)));
    // 인증 전 IP당 5자리: 동시에 15개를 열면 일부는 4029로 닫히고 다시 시도하면 붙는다
    let ready = 0;
    for (let round = 0; round < 6 && ready < 15; round++) {
      ready = 0;
      for (let i = 0; i < 15; i++) {
        let c = socks[i];
        if (!(c instanceof WsClient) || c.closed) {
          c = socks[i] = await WsClient.connect(s.port, { ip: '203.0.113.50' });
        }
        if (!c.frames.some((f: { t: string }) => f.t === 'ready')) {
          c.hello(tokens[i]!);
          try {
            await c.waitFor((f: { t: string }) => f.t === 'ready', 1000);
          } catch {
            continue;
          }
        }
        ready++;
      }
    }
    expect(ready).toBe(15);
    expect((await s.raw('GET', '/healthz', { headers: { 'x-real-ip': '203.0.113.50' } })).status).toBe(200);
    socks.forEach((c) => c instanceof WsClient && c.close());
  });

  it('pre-auth slot exhaustion does not block authenticated connections', async () => {
    s = await TestServer.start();
    const { token } = await s.login(U.editor);
    const idle: WsClient[] = [];
    for (let i = 0; i < 30; i++) idle.push(await WsClient.connect(s.port, { ip: `198.18.0.${i}` }));
    const extra = await WsClient.connect(s.port, { ip: '198.18.1.1' });
    expect((await extra.waitClose()).code).toBe(WS_CLOSE.TOO_MANY_CONNECTIONS);
    // 인증된 연결 하나를 먼저 열어 두었다면 영향이 없다: 자리를 비운 뒤 인증하고, 다시 30개를 채운다
    idle[0]!.hello(token);
    await idle[0]!.waitFor((f) => f.t === 'ready');
    const more = await WsClient.connect(s.port, { ip: '198.18.2.1' });
    await more.settle(50);
    // 인증된 연결은 그대로 받는다
    expect(idle[0]!.closed).toBeNull();
    // hello가 없는 연결은 3초 뒤 닫힌다
    expect((await idle[1]!.waitClose(5000)).code).toBe(WS_CLOSE.HELLO_TIMEOUT);
    idle.forEach((c) => c.close());
    more.close();
  });
});
