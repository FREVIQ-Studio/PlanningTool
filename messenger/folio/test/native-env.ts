// 선택 시험 공용 환경: 새 DB(부트스트랩 + 마이그레이션), PostgREST, FolioServer.
// FOLIO_TEST_PG_URL(슈퍼유저 접속)과 FOLIO_POSTGREST_BIN이 있을 때만 쓴다.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { SignJWT } from 'jose';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { applyBootstrap, applyMigrations } from '../src/db/migrate';
import { FolioConfigSchema, type FolioConfig } from '../src/config';
import { startFolioServer, type FolioServer } from '../src/server';

export const ADMIN = process.env.FOLIO_TEST_PG_URL;
export const POSTGREST = process.env.FOLIO_POSTGREST_BIN;
export const HAVE_NATIVE = !!ADMIN && !!POSTGREST;
export const JWT_SECRET = 'folio-test-jwt-secret-0123456789abcdef0123456789';
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'supabase', 'migrations');

export interface NativeEnv {
  owner: pg.Client;
  srv: FolioServer;
  base: string;
  anonKey: string;
  storageDir: string;
  dbName: string;
  /** 이 시험 DB 접속 주소(역할 이름, trust 인증) */
  dbUrl(user?: string): string;
  client(): SupabaseClient;
  /** 활성 사용자 하나를 만들고 로그인한 클라이언트를 준다 */
  user(email: string, role?: 'admin' | 'editor' | 'viewer', name?: string): Promise<{ sb: SupabaseClient; id: string; token: string }>;
  close(): Promise<void>;
}

export async function startNative(tag: string, pgrstPort: number, patch: (c: Record<string, unknown>) => void = () => {}, extra: { ticketPrivateKey?: string } = {}): Promise<NativeEnv> {
  const dbName = `folio_${tag}_${Date.now().toString(36)}`;
  const urlFor = (user?: string) => {
    const u = new URL(ADMIN!);
    u.pathname = `/${dbName}`;
    if (user) { u.username = user; u.password = ''; }
    return u.toString();
  };
  const root = new pg.Client({ connectionString: ADMIN });
  await root.connect();
  await root.query(`create database ${dbName} template template0 encoding 'UTF8' locale 'C'`);
  await root.end();
  const admin = new pg.Client({ connectionString: urlFor() });
  await admin.connect();
  await applyBootstrap(admin);
  await admin.end();
  const owner = new pg.Client({ connectionString: urlFor('postgres') });
  await owner.connect();
  await applyMigrations(owner, MIGRATIONS);

  const rest: ChildProcess = spawn(POSTGREST!, [], {
    env: {
      ...process.env,
      PATH: `${process.env.FOLIO_PG_BIN ?? ''};${process.env.PATH}`,
      PGRST_DB_URI: urlFor('authenticator'),
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_JWT_SECRET: JWT_SECRET,
      PGRST_JWT_AUD: 'authenticated',
      PGRST_SERVER_HOST: '127.0.0.1',
      PGRST_SERVER_PORT: String(pgrstPort),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${pgrstPort}/`)).status < 500) break; } catch { /* 기동 중 */ }
    await new Promise((r) => setTimeout(r, 100));
  }

  const anonKey = await new SignJWT({ role: 'anon', iss: 'folio' }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuedAt().setExpirationTime('10y').sign(new TextEncoder().encode(JWT_SECRET));
  const storageDir = mkdtempSync(join(tmpdir(), 'folio-storage-'));
  const raw: Record<string, unknown> = {
    listen: { host: '127.0.0.1', port: 0 },
    anon_key: anonKey,
    jwt_secret_file: 'unused',
    db_url_file: 'unused',
    postgrest_url: `http://127.0.0.1:${pgrstPort}`,
    storage_dir: storageDir,
    auth: { refresh_reuse_s: 0 },
  };
  patch(raw);
  const cfg: FolioConfig = FolioConfigSchema.parse(raw);
  const srv = await startFolioServer(cfg, { jwtSecret: new TextEncoder().encode(JWT_SECRET), dbUrl: urlFor('folio_server'), ...extra }, {
    log: { info() {}, warn: (m, f) => console.warn(m, f), error: (m, f) => console.error(m, f) },
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const client = () => createClient(base, anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });

  return {
    owner, srv, base, anonKey, storageDir, client, dbName, dbUrl: urlFor,
    async user(email, role = 'editor', name = email.split('@')[0]!) {
      const sb = client();
      const { data, error } = await sb.auth.signUp({ email, password: 'pass-1234', options: { data: { display_name: name } } });
      if (error || !data.session) throw new Error(`signup failed: ${error?.message}`);
      await owner.query(`update public.profiles set status = 'active', role = $2 where id = $1`, [data.user!.id, role]);
      return { sb, id: data.user!.id, token: data.session.access_token };
    },
    async close() {
      await srv.close();
      rest.kill();
      await owner.end();
      const r = new pg.Client({ connectionString: ADMIN });
      await r.connect();
      await r.query(`drop database if exists ${dbName} with (force)`);
      await r.end();
      rmSync(storageDir, { recursive: true, force: true });
    },
  };
}
