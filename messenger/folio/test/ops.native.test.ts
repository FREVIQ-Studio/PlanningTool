// Folio 운영(설계 5, 6.1): 마이그레이션 명령, 백업(메신저 암호화 백업에 함께 담기)·확인·복구, pg_restore로 DB 되살리기.
// 선택 시험: FOLIO_TEST_PG_URL, FOLIO_POSTGREST_BIN, FOLIO_PG_BIN(pg_dump·pg_restore)이 있을 때만 돈다.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keygen, restore, runBackup, verifyBackup } from '../../server/src/ops/backup';
import { TestServer } from '../../server/test/helpers';
import { BOOTSTRAP_SQL, listMigrations } from '../src/db/migrate';
import { runFolioCommand } from '../src/ops/cli';
import { clusterPart, migrateDb, restoreDb, urlWith } from '../src/ops/dbops';
import { ADMIN, HAVE_NATIVE, startNative, type NativeEnv } from './native-env';

const PG_BIN = process.env.FOLIO_PG_BIN;
const PASS = '오너의 백업 암호 123';
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const MIGRATIONS = join(import.meta.dirname, '..', '..', '..', 'supabase', 'migrations');

describe('부트스트랩 나누기', () => {
  it('복구용 클러스터 부분은 역할·DB 설정까지만이다', () => {
    const part = clusterPart(readFileSync(BOOTSTRAP_SQL, 'utf8'));
    expect(part).toMatch(/create role folio_backup login bypassrls/);
    expect(part).toMatch(/alter database %I set search_path/);
    expect(part).not.toMatch(/create table/);
  });
});

describe.skipIf(!HAVE_NATIVE || !PG_BIN)('Folio 운영: 마이그레이션·백업·복구', () => {
  let env: NativeEnv;
  let work: string;
  let s: TestServer;
  const extraDbs: string[] = [];
  let docPath = '';

  beforeAll(async () => {
    env = await startNative('o', 13304);
    work = mkdtempSync(join(tmpdir(), 'folio-ops-'));
    // 데이터: 사용자 둘, 문서 하나, 첨부 하나
    const ed = await env.user('ops@folio.test', 'editor', '운영');
    await env.user('ops2@folio.test', 'viewer', '운영2');
    const d = await ed.sb.rpc('create_document_v2', { p: { title: '백업 시험', discipline: 'common', parent_id: null, content: '# 백업', kind: 'markdown' } });
    docPath = `docs/${(d.data as { id: number }).id}/${randomUUID()}.png`;
    const up = await ed.sb.storage.from('attachments').upload(docPath, new Blob([PNG], { type: 'image/png' }));
    if (up.error) throw new Error(up.error.message);
    // 메신저 백업 설정에 Folio를 넣는다
    const cloud = join(work, 'cloud');
    const folioCfg = join(work, 'folio-config');
    mkdirSync(folioCfg);
    writeFileSync(join(folioCfg, 'jwt-secret'), 'folio-test-jwt-secret-0123456789abcdef0123456789');
    writeFileSync(join(folioCfg, 'folio.json'), '{"anon_key":"x"}');
    writeFileSync(join(work, 'backup.url'), env.dbUrl('folio_backup'));
    const pub = keygen(join(cloud, 'FolioMessenger', 'recovery-key.age'), PASS, 10).public_key;
    s = await TestServer.start({ config: { cloud_dir: cloud, backup: { public_key: pub },
      folio: { pg_bin: PG_BIN!, backup_db_url_file: join(work, 'backup.url'), storage_dir: env.storageDir, config_dir: folioCfg } } as never });
  }, 180_000);

  afterAll(async () => {
    await s?.stop();
    if (ADMIN) {
      const r = new pg.Client({ connectionString: ADMIN });
      await r.connect();
      for (const d of extraDbs) await r.query(`drop database if exists ${r.escapeIdentifier(d)} with (force)`);
      await r.end();
    }
    await env?.close();
    rmSync(work, { recursive: true, force: true });
  });

  it('folio-db-migrate: 새 DB를 만들고 부트스트랩·마이그레이션, 다시 하면 건너뛴다', async () => {
    const name = `folio_m_${Date.now().toString(36)}`;
    extraDbs.push(name);
    const o = { adminUrl: ADMIN!, ownerUrl: urlWith(ADMIN!, { user: 'postgres', password: '' }), bootstrapSql: readFileSync(BOOTSTRAP_SQL, 'utf8'), migrationsDir: MIGRATIONS, dbName: name };
    const first = await migrateDb(o);
    expect(first.created).toBe(true);
    expect(first.applied.length).toBe(listMigrations(MIGRATIONS).length);
    const again = await migrateDb(o);
    expect(again).toMatchObject({ created: false, applied: [] });
  }, 120_000);

  it('folio-db-passwords --bootstrap: 새 DB를 만들고 역할을 둔 뒤 비밀번호·접속 주소 파일을 쓴다(다시 하면 그대로)', async () => {
    const name = `folio_pw_${Date.now().toString(36)}`;
    extraDbs.push(name);
    const adminFile = join(work, 'admin-pw.url');
    writeFileSync(adminFile, ADMIN!);
    const dir = join(work, 'secrets');
    const args = ['--admin-url-file', adminFile, '--secrets-dir', dir, '--bootstrap', fileURLToPath(BOOTSTRAP_SQL), '--db', name];
    expect(await runFolioCommand('folio-db-passwords', args)).toBe(0);
    const files = readdirSync(dir).sort();
    expect(files).toEqual(['authenticator.password', 'authenticator.url', 'folio_backup.password', 'folio_backup.url', 'folio_server.password', 'folio_server.url', 'postgres.password', 'postgres.url']);
    const pw1 = readFileSync(join(dir, 'folio_server.password'), 'utf8');
    expect(new URL(readFileSync(join(dir, 'folio_server.url'), 'utf8')).pathname).toBe(`/${name}`);
    expect(await runFolioCommand('folio-db-passwords', args)).toBe(0);
    expect(readFileSync(join(dir, 'folio_server.password'), 'utf8')).toBe(pw1);
  }, 120_000);

  it('folio-dump-db: 업데이트 직전 사본을 만들고, 이미 있으면 덮어쓰지 않는다', async () => {
    const adminFile = join(work, 'admin.url');
    writeFileSync(adminFile, ADMIN!);
    const outPath = join(work, 'before-update.dump');
    const args = ['--admin-url-file', adminFile, '--pg-bin', PG_BIN!, '--out', outPath, '--db', env.dbName];
    expect(await runFolioCommand('folio-dump-db', args)).toBe(0);
    expect(readFileSync(outPath).subarray(0, 5).toString()).toBe('PGDMP');
    await expect(runFolioCommand('folio-dump-db', args)).rejects.toThrow(/이미 있습니다/);
  }, 120_000);

  it('메신저 백업에 Folio DB·첨부·설정이 함께 담기고, 확인·복구된다', async () => {
    const r = await runBackup(s.ctx.config, { freshSnapshot: true });
    expect(r.folio_files_added).toBe(1);
    const cloudFolio = readdirSync(join(s.ctx.config.paths.cloudRoot!, 'folio'));
    expect(cloudFolio.some((n) => n.endsWith('.dump.age'))).toBe(true);
    expect(cloudFolio.some((n) => n.endsWith('.config.json.age'))).toBe(true);
    // 평문이 클라우드에 없다
    for (const n of cloudFolio) expect(readFileSync(join(s.ctx.config.paths.cloudRoot!, 'folio', n)).includes(Buffer.from('folio-test-jwt-secret'))).toBe(false);
    const v = verifyBackup(s.ctx.config, PASS);
    expect(v.checked).toBeGreaterThanOrEqual(5);

    const target = join(work, 'restore');
    const rr = restore(s.ctx.config, { date: 'latest', target, caddyData: null, passphrase: PASS });
    expect(rr.folio).toEqual({ files: 1, config_files: 2 });
    expect(readFileSync(join(target, 'folio', 'storage', 'attachments', ...docPath.split('/'))).equals(PNG)).toBe(true);
    expect(readFileSync(join(target, 'folio', 'config', 'jwt-secret'), 'utf8')).toBe('folio-test-jwt-secret-0123456789abcdef0123456789');

    // 덤프로 DB 되살리기(새 이름), 같은 이름으로 한 번 더 하면 이전 DB를 남긴다
    const name = `folio_rs_${Date.now().toString(36)}`;
    const opts = { pgBin: PG_BIN!, adminUrl: ADMIN!, dump: join(target, 'folio', 'folio.dump'), bootstrapSql: readFileSync(BOOTSTRAP_SQL, 'utf8'), dbName: name };
    const one = await restoreDb(opts);
    extraDbs.push(name);
    expect(one).toMatchObject({ restored: name, previous: null, profiles: 2 });
    const two = await restoreDb({ ...opts, now: new Date(Date.now() + 1000) });
    expect(two.previous).toMatch(new RegExp(`^${name}_before_`));
    extraDbs.push(two.previous!);
    // 되살린 DB: 사용자·비밀번호 해시·첨부 행·권한(익명 거부)이 그대로다
    const c = new pg.Client({ connectionString: urlWith(ADMIN!, { db: name }) });
    await c.connect();
    try {
      const u = await c.query(`select email, encrypted_password from auth.users order by email`);
      expect(u.rows.map((x) => x.email)).toEqual(['ops2@folio.test', 'ops@folio.test']);
      expect(u.rows[0].encrypted_password).toMatch(/^\$2a\$10\$/);
      expect((await c.query(`select 1 from storage.objects where name = $1`, [docPath])).rowCount).toBe(1);
      await c.query('begin; set local role anon');
      await expect(c.query('select 1 from public.profiles')).rejects.toThrow(/permission denied/);
      await c.query('rollback');
      const sp = await c.query(`select setting from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase, unnest(s.setconfig) setting where d.datname = $1`, [name]);
      expect(sp.rows.map((x) => x.setting)).toContain('search_path="$user", public, extensions');
    } finally {
      await c.end();
    }
    expect(existsSync(join(target, 'folio', 'folio.dump'))).toBe(true);
  }, 180_000);
});
