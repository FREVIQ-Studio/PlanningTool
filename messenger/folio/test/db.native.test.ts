// Folio 서버 DB(설계 4.1, 7장): Windows PostgreSQL 위 부트스트랩·마이그레이션·역할·실시간 신호·PostgREST.
// 선택 시험: FOLIO_TEST_PG_URL(슈퍼유저 접속, 예: dev-pg.mjs의 주소)이 있을 때만 돈다.
// FOLIO_POSTGREST_BIN(postgrest.exe 경로)도 있으면 실제 PostgREST로 RPC·뷰·권한을 확인한다.
import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyBootstrap, applyMigrations, listMigrations } from '../src/db/migrate';

const ADMIN = process.env.FOLIO_TEST_PG_URL;
const POSTGREST = process.env.FOLIO_POSTGREST_BIN;
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'supabase', 'migrations');
const JWT_SECRET = 'folio-test-jwt-secret-0123456789abcdef0123456789';
const PGRST_PORT = 13300;

const dbName = `folio_n_${Date.now().toString(36)}`;
const urlFor = (user?: string) => {
  const u = new URL(ADMIN!);
  u.pathname = `/${dbName}`;
  if (user) { u.username = user; u.password = ''; }
  return u.toString();
};
const sign = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('10m')
    .sign(new TextEncoder().encode(JWT_SECRET));

describe.skipIf(!ADMIN)('Folio DB (Windows PostgreSQL)', () => {
  let admin: pg.Client;
  let owner: pg.Client;
  let rest: ChildProcess | undefined;

  beforeAll(async () => {
    const root = new pg.Client({ connectionString: ADMIN });
    await root.connect();
    await root.query(`create database ${dbName} template template0 encoding 'UTF8' locale 'C'`);
    await root.end();
    admin = new pg.Client({ connectionString: urlFor() });
    await admin.connect();
    await applyBootstrap(admin);
    owner = new pg.Client({ connectionString: urlFor('postgres') });
    await owner.connect();
  }, 120_000);

  afterAll(async () => {
    rest?.kill();
    await owner?.end();
    await admin?.end();
    if (!ADMIN) return;
    const root = new pg.Client({ connectionString: ADMIN });
    await root.connect();
    await root.query(`drop database if exists ${dbName} with (force)`);
    await root.end();
  });

  it('마이그레이션을 모두 적용하고, 다시 돌리면 아무것도 하지 않는다', async () => {
    const first = await applyMigrations(owner, MIGRATIONS);
    expect(first.applied.length).toBe(listMigrations(MIGRATIONS).length);
    await applyBootstrap(admin); // 부트스트랩도 다시 돌려도 안전하다
    const again = await applyMigrations(owner, MIGRATIONS);
    expect(again).toEqual({ applied: [], skipped: first.applied.length });
  }, 120_000);

  it('postgres는 슈퍼유저가 아니고 앱 객체의 주인이다(클라우드와 같은 조건)', async () => {
    const r = await admin.query(`select rolsuper from pg_roles where rolname = 'postgres'`);
    expect(r.rows[0].rolsuper).toBe(false);
    const o = await admin.query(`select pg_get_userbyid(relowner) o from pg_class where oid = 'public.profiles'::regclass`);
    expect(o.rows[0].o).toBe('postgres');
  });

  it('authenticator는 service_role로 바꿀 수 없다', async () => {
    const c = new pg.Client({ connectionString: urlFor('authenticator') });
    await c.connect();
    try {
      await expect(c.query('set role service_role')).rejects.toThrow(/permission denied/);
      await c.query('set role authenticated');
    } finally { await c.end(); }
  });

  it('익명과 로그인 사용자는 앱 표를 직접 읽거나 쓰지 못한다(RPC·뷰만)', async () => {
    const c = new pg.Client({ connectionString: urlFor('folio_server') });
    await c.connect();
    try {
      await c.query('begin');
      await c.query('set local role anon');
      await expect(c.query('select 1 from public.profiles limit 1')).rejects.toThrow(/permission denied/);
      await c.query('rollback');
      await c.query('begin');
      await c.query('set local role authenticated');
      await expect(c.query(`delete from public.change_log`)).rejects.toThrow(/permission denied/);
      await c.query('rollback');
    } finally { await c.end(); }
  });

  it('change_log에 행이 들어오면 folio_change 신호가 문장마다 한 번 온다', async () => {
    const listener = new pg.Client({ connectionString: urlFor('folio_server') });
    await listener.connect();
    const got: string[] = [];
    listener.on('notification', (n) => got.push(n.channel));
    await listener.query('listen folio_change');
    await owner.query(`insert into public.change_log (entity_type, entity_id, action, summary)
      select 'item', '1', 'update', '신호 시험' from generate_series(1, 3)`);
    for (let i = 0; i < 50 && got.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    await listener.end();
    expect(got).toEqual(['folio_change']);
  });

  describe.skipIf(!POSTGREST)('PostgREST (공식 Windows 빌드)', () => {
    beforeAll(async () => {
      rest = spawn(POSTGREST!, [], {
        env: {
          ...process.env,
          PATH: `${process.env.FOLIO_PG_BIN ?? ''};${process.env.PATH}`,
          PGRST_DB_URI: urlFor('authenticator'),
          PGRST_DB_SCHEMAS: 'public',
          PGRST_DB_ANON_ROLE: 'anon',
          PGRST_JWT_SECRET: JWT_SECRET,
          PGRST_JWT_AUD: 'authenticated',
          PGRST_SERVER_HOST: '127.0.0.1',
          PGRST_SERVER_PORT: String(PGRST_PORT),
          PGRST_DB_CHANNEL_ENABLED: 'true',
        },
        stdio: 'ignore',
      });
      for (let i = 0; i < 100; i++) {
        try { if ((await fetch(`http://127.0.0.1:${PGRST_PORT}/`)).status < 500) return; } catch { /* 기동 중 */ }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('PostgREST가 뜨지 않았다');
    }, 30_000);

    it('익명은 표를 읽지 못하고, 로그인 사용자는 RLS대로 읽는다', async () => {
      const uid = (await owner.query(`insert into auth.users (email, raw_user_meta_data) values ('rest@folio.test', '{"display_name":"레스트"}') returning id`)).rows[0].id;
      await owner.query(`update public.profiles set status = 'active', role = 'editor' where id = $1`, [uid]);
      const anon = await fetch(`http://127.0.0.1:${PGRST_PORT}/profiles?select=id`);
      expect(anon.status).toBe(401);
      const token = await sign({ sub: uid, role: 'authenticated', aud: 'authenticated' });
      const me = await fetch(`http://127.0.0.1:${PGRST_PORT}/profiles?select=id,display_name&id=eq.${uid}`, { headers: { authorization: `Bearer ${token}` } });
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual([{ id: uid, display_name: '레스트' }]);
    });

    it('service_role 토큰은 거부된다(authenticator가 바꿀 수 없다)', async () => {
      const token = await sign({ role: 'service_role', aud: 'authenticated' });
      const r = await fetch(`http://127.0.0.1:${PGRST_PORT}/profiles?select=id`, { headers: { authorization: `Bearer ${token}` } });
      expect(r.status).toBeGreaterThanOrEqual(400);
    });

    it('쓰기 RPC가 SECURITY DEFINER로 동작하고 request.headers를 넘긴다', async () => {
      const uid = (await owner.query(`select id from auth.users where email = 'rest@folio.test'`)).rows[0].id;
      const token = await sign({ sub: uid, role: 'authenticated', aud: 'authenticated' });
      const r = await fetch(`http://127.0.0.1:${PGRST_PORT}/rpc/update_my_profile`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ p_display_name: '레스트2' }),
      });
      expect(r.status).toBeLessThan(300);
      const p = await owner.query(`select display_name from public.profiles where id = $1`, [uid]);
      expect(p.rows[0].display_name).toBe('레스트2');
    });

    it('잘못 서명한 토큰은 401', async () => {
      const bad = await new SignJWT({ sub: 'x', role: 'authenticated', aud: 'authenticated' }).setProtectedHeader({ alg: 'HS256' })
        .setExpirationTime('10m').sign(new TextEncoder().encode('wrong-secret-wrong-secret-wrong-secret!!'));
      const r = await fetch(`http://127.0.0.1:${PGRST_PORT}/profiles?select=id`, { headers: { authorization: `Bearer ${bad}` } });
      expect(r.status).toBe(401);
    });
  });
});
