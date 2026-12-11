// FolioServer 로그인(설계 4.2)과 /rest/v1 중계를 실제 supabase-js로 확인한다.
// 선택 시험: FOLIO_TEST_PG_URL(슈퍼유저 접속)과 FOLIO_POSTGREST_BIN이 있을 때만 돈다.
import type pg from 'pg';
import { SignJWT, decodeJwt } from 'jose';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FolioServer } from '../src/server';
import { HAVE_NATIVE, startNative, type NativeEnv } from './native-env';

describe.skipIf(!HAVE_NATIVE)('FolioServer 로그인과 REST 중계', () => {
  let env: NativeEnv;
  let owner: pg.Client;
  let srv: FolioServer;
  let base = '';
  let anonKey = '';
  const client = (): SupabaseClient => env.client();

  beforeAll(async () => {
    env = await startNative('a', 13301);
    ({ owner, srv, base, anonKey } = env);
  }, 180_000);

  afterAll(async () => {
    await env?.close();
  });


  it('apikey가 없거나 틀리면 401, 사전 요청(OPTIONS)과 healthz는 키 없이 된다', async () => {
    expect((await fetch(`${base}/rest/v1/profiles`)).status).toBe(401);
    expect((await fetch(`${base}/auth/v1/user`, { headers: { apikey: 'nope' } })).status).toBe(401);
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const pre = await fetch(`${base}/rest/v1/profiles`, {
      method: 'OPTIONS',
      headers: { origin: 'http://tauri.localhost', 'access-control-request-method': 'GET', 'access-control-request-headers': 'apikey, authorization' },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('http://tauri.localhost');
    const other = await fetch(`${base}/rest/v1/profiles`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    expect((await fetch(`${base}/storage/v1/bucket`, { headers: { apikey: anonKey } })).status).toBe(404);
  });

  it('가입하면 바로 세션이 오고, 트리거가 프로필을 만든다', async () => {
    const sb = client();
    const { data, error } = await sb.auth.signUp({
      email: 'Kim@Folio.test', password: 'pass-1234',
      options: { data: { display_name: '김폴리오', discipline: 'design' } },
    });
    expect(error).toBeNull();
    expect(data.session?.access_token).toBeTruthy();
    expect(data.user?.email).toBe('kim@folio.test');
    expect(data.user?.user_metadata.display_name).toBe('김폴리오');
    const claims = decodeJwt(data.session!.access_token);
    expect(claims).toMatchObject({ role: 'authenticated', aud: 'authenticated', sub: data.user!.id, email: 'kim@folio.test' });
    const p = await owner.query(`select display_name from public.profiles where id = $1`, [data.user!.id]);
    expect(p.rows[0].display_name).toBe('김폴리오');
    // 저장된 해시는 bcrypt($2a$, 클라우드 GoTrue와 같은 형식)
    const h = await owner.query(`select encrypted_password from auth.users where id = $1`, [data.user!.id]);
    expect(h.rows[0].encrypted_password).toMatch(/^\$2a\$10\$/);
  });

  it('같은 주소로 다시 가입하면 "User already registered", 짧은 비밀번호는 "Password should be…"', async () => {
    const dup = await client().auth.signUp({ email: 'kim@folio.test', password: 'pass-1234' });
    expect(dup.error?.message).toBe('User already registered');
    const weak = await client().auth.signUp({ email: 'weak@folio.test', password: '123' });
    expect(weak.error?.message).toMatch(/^Password should be/);
  });

  it('가입 코드가 틀리면 "Database error saving new user"이고 사용자가 남지 않는다', async () => {
    await owner.query(`update public.app_settings set signup_code_hash = app.hash_signup_code('open-sesame') where id`);
    try {
      const bad = await client().auth.signUp({ email: 'code@folio.test', password: 'pass-1234', options: { data: { display_name: '코드', signup_code: 'wrong' } } });
      expect(bad.error?.message).toBe('Database error saving new user');
      expect((await owner.query(`select 1 from auth.users where email = 'code@folio.test'`)).rowCount).toBe(0);
      const ok = await client().auth.signUp({ email: 'code@folio.test', password: 'pass-1234', options: { data: { display_name: '코드', signup_code: 'open-sesame' } } });
      expect(ok.error).toBeNull();
      const meta = await owner.query(`select raw_user_meta_data from auth.users where email = 'code@folio.test'`);
      expect(meta.rows[0].raw_user_meta_data.signup_code).toBeUndefined();
    } finally {
      await owner.query(`update public.app_settings set signup_code_hash = null where id`);
    }
  });

  it('비밀번호 로그인, 틀리면 "Invalid login credentials", getUser와 RLS 읽기가 된다', async () => {
    const sb = client();
    const bad = await sb.auth.signInWithPassword({ email: 'kim@folio.test', password: 'nope-nope' });
    expect(bad.error?.message).toBe('Invalid login credentials');
    const nouser = await sb.auth.signInWithPassword({ email: 'nobody@folio.test', password: 'pass-1234' });
    expect(nouser.error?.message).toBe('Invalid login credentials');
    const { data, error } = await sb.auth.signInWithPassword({ email: 'KIM@folio.test', password: 'pass-1234' });
    expect(error).toBeNull();
    const u = await sb.auth.getUser();
    expect(u.data.user?.id).toBe(data.user!.id);
    expect(u.data.user?.identities?.[0]?.provider).toBe('email');
    await owner.query(`update public.profiles set status = 'active', role = 'editor' where id = $1`, [data.user!.id]);
    const me = await sb.from('profiles').select('id, display_name').eq('id', data.user!.id);
    expect(me.error).toBeNull();
    expect(me.data).toEqual([{ id: data.user!.id, display_name: '김폴리오' }]);
    const rpc = await sb.rpc('update_my_profile', { p_display_name: '김폴리오2' });
    expect(rpc.error).toBeNull();
    expect((await owner.query(`select display_name from public.profiles where id = $1`, [data.user!.id])).rows[0].display_name).toBe('김폴리오2');
  });

  it('갱신 토큰은 쓸 때마다 바뀌고, 쓴 토큰이 다시 오면 그 세션을 끊는다', async () => {
    const sb = client();
    const { data } = await sb.auth.signInWithPassword({ email: 'kim@folio.test', password: 'pass-1234' });
    const first = data.session!;
    const r1 = await sb.auth.refreshSession({ refresh_token: first.refresh_token });
    expect(r1.error).toBeNull();
    expect(r1.data.session!.refresh_token).not.toBe(first.refresh_token);
    expect(decodeJwt(r1.data.session!.access_token).session_id).toBe(decodeJwt(first.access_token).session_id);
    await new Promise((r) => setTimeout(r, 1100)); // 재사용 허용 0초
    const reuse = await client().auth.refreshSession({ refresh_token: first.refresh_token });
    expect(reuse.error?.message).toMatch(/Already Used|Not Found/);
    const after = await client().auth.refreshSession({ refresh_token: r1.data.session!.refresh_token });
    expect(after.error).not.toBeNull(); // 세션이 끊겼다
    const u = await client().auth.getUser(r1.data.session!.access_token);
    expect(u.error).not.toBeNull();
  });

  it('비밀번호를 바꾸면 다른 세션이 끊기고 새 비밀번호로 로그인된다', async () => {
    const a = client();
    const b = client();
    await a.auth.signInWithPassword({ email: 'kim@folio.test', password: 'pass-1234' });
    const sb = await b.auth.signInWithPassword({ email: 'kim@folio.test', password: 'pass-1234' });
    const up = await a.auth.updateUser({ password: 'pass-5678' });
    expect(up.error).toBeNull();
    expect((await a.auth.getUser()).error).toBeNull();
    expect((await client().auth.getUser(sb.data.session!.access_token)).error).not.toBeNull();
    expect((await client().auth.signInWithPassword({ email: 'kim@folio.test', password: 'pass-1234' })).error?.message).toBe('Invalid login credentials');
    expect((await client().auth.signInWithPassword({ email: 'kim@folio.test', password: 'pass-5678' })).error).toBeNull();
  });

  it('로그아웃(local)하면 그 토큰은 더 쓰이지 않는다', async () => {
    const sb = client();
    const { data } = await sb.auth.signInWithPassword({ email: 'kim@folio.test', password: 'pass-5678' });
    const token = data.session!.access_token;
    const { error } = await sb.auth.signOut({ scope: 'local' });
    expect(error).toBeNull();
    expect((await client().auth.getUser(token)).error).not.toBeNull();
  });

  it('CLI 로그인 링크(magiclink token_hash)는 한 번만 세션으로 바뀐다', async () => {
    const uid = (await owner.query(`select id from auth.users where email = 'kim@folio.test'`)).rows[0].id;
    const hash = await srv.auth.generateMagiclink(uid);
    expect(hash).toMatch(/^[A-Za-z0-9_-]{16,200}$/);
    // pt CLI와 같은 원시 호출
    const post = (body: unknown) => fetch(`${base}/auth/v1/verify`, { method: 'POST', headers: { apikey: anonKey, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ok = await post({ type: 'magiclink', token_hash: hash });
    expect(ok.status).toBe(200);
    const s = (await ok.json()) as { access_token: string; refresh_token: string; user: { id: string } };
    expect(s.user.id).toBe(uid);
    expect((await post({ type: 'magiclink', token_hash: hash })).status).toBe(403);
    const sb = client();
    const v = await sb.auth.verifyOtp({ type: 'magiclink', token_hash: await srv.auth.generateMagiclink(uid) });
    expect(v.error).toBeNull();
    expect(v.data.session?.user.id).toBe(uid);
  });

  it('관리자 재설정은 모든 세션을 끊고, 삭제하면 로그인되지 않는다', async () => {
    const sb = client();
    const { data } = await sb.auth.signUp({ email: 'gone@folio.test', password: 'pass-1234', options: { data: { display_name: '삭제' } } });
    await srv.auth.setPassword(data.user!.id, 'reset-9999', null);
    expect((await client().auth.getUser(data.session!.access_token)).error).not.toBeNull();
    expect((await client().auth.signInWithPassword({ email: 'gone@folio.test', password: 'reset-9999' })).error).toBeNull();
    await srv.auth.deleteUser(data.user!.id);
    expect((await client().auth.signInWithPassword({ email: 'gone@folio.test', password: 'reset-9999' })).error?.message).toBe('Invalid login credentials');
  });

  it('같은 주소로 비밀번호를 5번 틀리면 잠시 막힌다(429)', async () => {
    for (let i = 0; i < 5; i++) await client().auth.signInWithPassword({ email: 'code@folio.test', password: `wrong-${i}-x` });
    const r = await client().auth.signInWithPassword({ email: 'code@folio.test', password: 'pass-1234' });
    expect(r.error?.status).toBe(429);
    // 다른 주소는 막히지 않는다
    expect((await client().auth.signInWithPassword({ email: 'kim@folio.test', password: 'pass-5678' })).error).toBeNull();
  });

  it('동시에 여러 번 틀려도 한도(5)를 넘겨 비밀번호를 대조하지 않는다', async () => {
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => client().auth.signInWithPassword({ email: 'burst@folio.test', password: `wrong-${i}-x` })));
    const tried = rs.filter((r) => r.error?.status === 400).length;
    expect(tried).toBeLessThanOrEqual(5);
    expect(rs.filter((r) => r.error?.status === 429).length).toBe(12 - tried);
  });

  it('위조한 토큰(다른 비밀)은 /auth와 /rest 모두 거부된다', async () => {
    const forged = await new SignJWT({ role: 'authenticated', aud: 'authenticated', session_id: '00000000-0000-0000-0000-000000000000' })
      .setSubject('00000000-0000-0000-0000-000000000000').setProtectedHeader({ alg: 'HS256' }).setExpirationTime('10m')
      .sign(new TextEncoder().encode('another-secret-another-secret-another!!'));
    expect((await client().auth.getUser(forged)).error).not.toBeNull();
    const r = await fetch(`${base}/rest/v1/profiles?select=id`, { headers: { apikey: anonKey, authorization: `Bearer ${forged}` } });
    expect(r.status).toBe(401);
  });
});
