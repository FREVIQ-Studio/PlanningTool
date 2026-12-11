// 클라우드 → 서버 PC 데이터 옮기기(설계 6.2): 내보내기 → 시험 DB에 넣기·점검 → 암호화 묶음 → 빈 서버 DB에 가져오기.
// "클라우드"는 시험 Folio DB(같은 표 모양)로 흉내 낸다. 실제 클라우드 리허설은 PR 6 기록에 있다.
// 선택 시험: FOLIO_TEST_PG_URL, FOLIO_POSTGREST_BIN, FOLIO_PG_BIN이 있을 때만 돈다.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as age from '../../server/src/ops/age';
import { cloudUnchanged, exportCloud, importBundle, loadExport, makeBundle, readExport } from '../../server/src/ops/folio-migrate';
import { BOOTSTRAP_SQL } from '../src/db/migrate';
import { migrateDb, urlWith } from '../src/ops/dbops';
import { ADMIN, HAVE_NATIVE, startNative, type NativeEnv } from './native-env';

const PG_BIN = process.env.FOLIO_PG_BIN;
const MIGRATIONS = join(import.meta.dirname, '..', '..', '..', 'supabase', 'migrations');
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

describe.skipIf(!HAVE_NATIVE || !PG_BIN)('Folio 데이터 옮기기', () => {
  let src: NativeEnv;
  let work: string;
  const dbs: string[] = [];
  const stamp = Date.now().toString(36);
  const loaded = `folio_mt_${stamp}`;
  const imported = `folio_mi_${stamp}`;
  const id = age.generateIdentity();
  const priv = age.parseIdentity(id.secret).priv;
  let exportDir = '';
  let testStorage = '';
  let bundle = '';
  let userIds: string[] = [];

  const query = async (db: string, sql: string) => {
    const c = new pg.Client({ connectionString: urlWith(ADMIN!, { db }) });
    await c.connect();
    try { return (await c.query(sql)).rows; } finally { await c.end(); }
  };

  beforeAll(async () => {
    src = await startNative('ms', 13306);
    work = mkdtempSync(join(tmpdir(), 'folio-migrate-'));
    const ed = await src.user('mig@folio.test', 'editor', '이전');
    const vw = await src.user('mig2@folio.test', 'viewer', '이전2');
    userIds = [ed.id, vw.id];
    const d = await ed.sb.rpc('create_document_v2', { p: { title: '이전 시험', discipline: 'common', parent_id: null, content: '# 이전', kind: 'markdown' } });
    const path = `docs/${(d.data as { id: number }).id}/${randomUUID()}.png`;
    const up = await ed.sb.storage.from('attachments').upload(path, new Blob([PNG], { type: 'image/png' }));
    if (up.error) throw new Error(up.error.message);
    // 원본에만 있는 세션은 옮기지 않는다(모두 다시 로그인)
    expect(Number((await query(src.dbName, 'select count(*) n from auth.sessions'))[0].n)).toBeGreaterThan(0);
  }, 120_000);

  afterAll(async () => {
    await src?.close();
    const r = new pg.Client({ connectionString: ADMIN });
    await r.connect();
    for (const db of [loaded, imported, ...dbs]) await r.query(`drop database if exists ${db} with (force)`);
    await r.end();
    rmSync(work, { recursive: true, force: true });
  });

  it('원본을 읽기 전용으로 내보낸다', async () => {
    exportDir = join(work, 'export');
    const r = await exportCloud({ srcUrl: src.dbUrl(), pgBin: PG_BIN!, out: exportDir, files: { kind: 'dir', dir: src.storageDir } });
    expect(r.files).toBe(1);
    const info = readExport(exportDir);
    expect(info.counts['auth.users']).toBe(2);
    expect(info.counts['public.profiles']).toBe(2);
    expect(info.counts['storage.objects']).toBe(1);
    expect(info.migrations.length).toBeGreaterThan(30);
    // 덤프 뒤 새 쓰기 확인(설계 6.3의 4번): 문서를 만들었으니 change_log가 있다
    expect(info.change_log_max).toBeGreaterThan(0);
    expect(await cloudUnchanged({ srcUrl: src.dbUrl(), exportDir })).toEqual({ ok: true, export_max: info.change_log_max, now_max: info.change_log_max });
    const users = readFileSync(join(exportDir, 'auth-users.csv'), 'utf8');
    expect(users).toContain('mig@folio.test');
    expect(users).not.toMatch(/refresh|session/i);
    await expect(exportCloud({ srcUrl: src.dbUrl(), pgBin: PG_BIN!, out: exportDir, files: { kind: 'dir', dir: src.storageDir } })).rejects.toThrow(/이미/);
  }, 60_000);

  it('덤프 뒤 원본에 쓰기가 생기면 알린다', async () => {
    const before = readExport(exportDir).change_log_max!;
    await query(src.dbName, `insert into public.change_log (entity_type, entity_id, action, summary) select entity_type, entity_id, action, summary from public.change_log order by id limit 1`);
    const r = await cloudUnchanged({ srcUrl: src.dbUrl(), exportDir });
    expect(r.ok).toBe(false);
    expect(r.now_max).toBeGreaterThan(before);
  }, 30_000);

  it('이 PC 시험 DB(새로 설치한 모양)에 넣고 행 수·첨부 해시를 대조한다', async () => {
    await migrateDb({ adminUrl: ADMIN!, ownerUrl: urlWith(ADMIN!, { user: 'postgres', password: '' }), bootstrapSql: readFileSync(BOOTSTRAP_SQL, 'utf8'), migrationsDir: MIGRATIONS, dbName: loaded });
    testStorage = join(work, 'test-storage');
    const r = await loadExport({ adminUrl: ADMIN!, pgBin: PG_BIN!, dbName: loaded, exportDir, storageDir: testStorage });
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    // 비밀번호 해시가 그대로 와서 같은 비밀번호로 맞는다
    const ok = await query(loaded, `select count(*) n from auth.users where encrypted_password = extensions.crypt('pass-1234', encrypted_password)`);
    expect(Number(ok[0].n)).toBe(2);
    expect(Number((await query(loaded, 'select count(*) n from auth.sessions'))[0].n)).toBe(0);
    // 두 번 넣지 않는다
    await expect(loadExport({ adminUrl: ADMIN!, pgBin: PG_BIN!, dbName: loaded, exportDir, storageDir: join(work, 'x') })).rejects.toThrow(/비어 있지 않습니다/);
  }, 120_000);

  it('오너 공개 키로 묶음을 만들고 빈 서버 DB에 가져온다', async () => {
    bundle = join(work, 'bundle');
    const b = await makeBundle({ adminUrl: ADMIN!, pgBin: PG_BIN!, dbName: loaded, exportDir, storageDir: testStorage, recipient: id.recipient, out: bundle });
    expect(b.files).toBe(1);
    // 묶음 안에 평문 계정이 없다
    for (const f of readdirSync(bundle, { recursive: true }) as string[]) {
      const p = join(bundle, f);
      try { expect(readFileSync(p).includes('mig@folio.test')).toBe(false); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EISDIR') throw e; }
    }
    const storage = join(work, 'server-storage');
    const r = await importBundle({ bundle, priv, adminUrl: ADMIN!, pgBin: PG_BIN!, bootstrapSql: readFileSync(BOOTSTRAP_SQL, 'utf8'), dbName: imported, storageDir: storage, work: join(work, 'import-work') });
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.previous).toBeNull();
    const rows = await query(imported, `select id::text from auth.users order by email`);
    expect(rows.map((x) => x.id).sort()).toEqual([...userIds].sort());
    // 이미 데이터가 있으면 거절
    await expect(importBundle({ bundle, priv, adminUrl: ADMIN!, pgBin: PG_BIN!, bootstrapSql: readFileSync(BOOTSTRAP_SQL, 'utf8'), dbName: imported, storageDir: join(work, 's2'), work: join(work, 'w2') }))
      .rejects.toThrow(/비어 있지 않습니다/);
  }, 120_000);

  it('다른 키·바뀐 파일은 거절한다', async () => {
    const other = age.parseIdentity(age.generateIdentity().secret).priv;
    const fresh = `folio_mx_${stamp}`;
    dbs.push(fresh);
    const opts = { bundle, adminUrl: ADMIN!, pgBin: PG_BIN!, bootstrapSql: readFileSync(BOOTSTRAP_SQL, 'utf8'), dbName: fresh, storageDir: join(work, 's3'), work: join(work, 'w3') };
    await expect(importBundle({ ...opts, priv: other })).rejects.toThrow(/복구 키/);
    // 첨부 하나를 다른 묶음의 것(같은 키, 다른 내용)으로 바꾼다
    const files = (readdirSync(join(bundle, 'files'), { recursive: true }) as string[]).filter((f) => f.endsWith('.age'));
    const target = join(bundle, 'files', files[0]!);
    const plain = join(work, 'other.bin');
    writeFileSync(plain, Buffer.from('not the same file'));
    age.encryptFile(plain, `${target}.new`, [{ kind: 'x25519', publicKey: age.parseRecipient(id.recipient) }]);
    rmSync(target);
    const { renameSync } = await import('node:fs');
    renameSync(`${target}.new`, target);
    await expect(importBundle({ ...opts, priv })).rejects.toThrow(/해시/);
    // DB를 바꾸기 전에 멈췄다
    expect(await query('postgres', `select datname from pg_database where datname = '${fresh}'`)).toEqual([]);
  }, 120_000);
});
