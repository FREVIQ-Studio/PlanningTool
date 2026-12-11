// DB 테스트 실행기 (pgTAP)
//
//   node scripts/db-test.mjs --lite     오프라인: PGlite(WASM Postgres) + Supabase 흉내(scripts/lite)에
//                                        마이그레이션을 적용하고 테스트한다. 네트워크·Docker 불필요.
//   node scripts/db-test.mjs --remote   원격 개발 DB(.env.local의 SUPABASE_DB_URL, Session pooler)에서 테스트한다.
//                                        마이그레이션은 미리 `npm run db:push`로 올려 둔다.
//   node scripts/db-test.mjs --native   Folio 서버용 Windows PostgreSQL(docs/design/folio-server-design.md 7장).
//                                        FOLIO_TEST_PG_URL(슈퍼유저 접속, 기본: dev-pg.mjs 클러스터)에 새 DB를 만들어
//                                        부트스트랩 → 마이그레이션(postgres 역할) → 테스트 → DB 삭제.
//
// 각 테스트 파일은 BEGIN … ROLLBACK 안에서 실행된다. 테스트가 만든 사용자·데이터는 모두 되돌려져
// 개발 DB에 남지 않는다. 비밀 값은 출력하지 않는다.

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib/env.mjs';
import { openRemotePg } from './lib/pg.mjs';
import { BACKUP_TABLES } from './backup-tables.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(root, 'supabase', 'migrations');
const testsDir = join(root, 'supabase', 'tests');
const mode = process.argv.includes('--remote') ? 'remote' : process.argv.includes('--native') ? 'native' : 'lite';
const only = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length);

const helpers = readFileSync(join(testsDir, '_helpers.sql'), 'utf8');
const testFiles = readdirSync(testsDir)
  .filter((f) => f.endsWith('.test.sql'))
  .filter((f) => !only || f.includes(only))
  .sort();

function tapLinesFromResults(results) {
  const lines = [];
  for (const r of results) {
    for (const row of r.rows ?? []) {
      for (const v of Object.values(row)) {
        if (typeof v !== 'string') continue;
        for (const line of v.split('\n')) {
          if (/^(?:(?:not ok|ok)\s+\d+\b|1\.\.|#|\s+#)/.test(line)) lines.push(line);
        }
      }
    }
  }
  return lines;
}

async function makeLite() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pgtap } = await import('@electric-sql/pglite-pgtap');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const db = new PGlite({ extensions: { pgtap, pg_trgm } });
  await db.exec(readFileSync(join(root, 'scripts', 'lite', 'supabase-stub.sql'), 'utf8'));
  for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    try {
      await db.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    } catch (e) {
      throw new Error(`마이그레이션 실패: ${f}\n${e.message}`);
    }
  }
  await db.exec('create extension if not exists pgtap;');
  return {
    exec: async (sql) => db.exec(sql),
    close: async () => db.close(),
  };
}

async function makeRemote() {
  const env = loadEnv(root);
  if (!env.SUPABASE_DB_URL) {
    throw new Error('.env.local에 SUPABASE_DB_URL이 없습니다. .env.example을 참고하세요.');
  }
  const client = await openRemotePg(env);
  return {
    exec: async (sql) => {
      const r = await client.query(sql);
      return Array.isArray(r) ? r : [r];
    },
    close: async () => client.end(),
  };
}

async function makeNative() {
  const pg = (await import('pg')).default;
  const { applyBootstrap, applyMigrations } = await import('../messenger/folio/src/db/migrate.ts');
  const adminUrl = new URL(process.env.FOLIO_TEST_PG_URL ?? 'postgres://folio_admin@127.0.0.1:55432/postgres');
  const dbName = `folio_t_${Date.now().toString(36)}_${process.pid}`;
  const root0 = new pg.Client({ connectionString: adminUrl.toString() });
  await root0.connect();
  await root0.query(`create database ${dbName} template template0 encoding 'UTF8' locale 'C'`);
  await root0.end();
  const at = (user) => { const u = new URL(adminUrl); u.pathname = `/${dbName}`; if (user) { u.username = user; u.password = ''; } return u.toString(); };
  const admin = new pg.Client({ connectionString: at() });
  await admin.connect();
  const t0 = Date.now();
  await applyBootstrap(admin);
  await admin.query('create extension if not exists pgtap with schema extensions');
  const owner = new pg.Client({ connectionString: at('postgres') });
  await owner.connect();
  const r = await applyMigrations(owner, migrationsDir);
  console.log(`부트스트랩 + 마이그레이션 ${r.applied.length}개: ${Date.now() - t0}ms (DB ${dbName})`);
  return {
    exec: async (sql) => {
      const res = await owner.query(sql);
      return Array.isArray(res) ? res : [res];
    },
    close: async () => {
      await owner.end();
      await admin.end();
      const root1 = new pg.Client({ connectionString: adminUrl.toString() });
      await root1.connect();
      await root1.query(`drop database if exists ${dbName} with (force)`);
      await root1.end();
    },
  };
}

const db = mode === 'remote' ? await makeRemote() : mode === 'native' ? await makeNative() : await makeLite();
const modeName = { remote: '원격 개발 DB', native: 'Windows PostgreSQL(Folio 서버)', lite: 'PGlite 오프라인' }[mode];
console.log(`DB 테스트 (${modeName}) — 파일 ${testFiles.length}개`);

let failedFiles = 0;
let total = 0;
let failed = 0;
for (const f of testFiles) {
  const body = readFileSync(join(testsDir, f), 'utf8');
  let lines = [];
  let error = null;
  try {
    await db.exec('begin;');
    if (mode === 'remote') await db.exec('create extension if not exists pgtap with schema extensions;');
    if (mode === 'native') await db.exec('set local search_path to public, extensions;');
    await db.exec(helpers);
    if (f.startsWith('15_backup_tables')) {
      const qualified = BACKUP_TABLES.map((name, index) => {
        if (!/^[a-z][a-z_]*\.[a-z][a-z0-9_]*$/.test(name)) throw new Error('잘못된 백업 테이블 이름');
        return `('${name}', ${index})`;
      }).join(', ');
      await db.exec(`create temp table backup_table_order (qualified text primary key, ordinal int);
        insert into backup_table_order values ${qualified};`);
    }
    lines = tapLinesFromResults(await db.exec(body));
  } catch (e) {
    error = e;
  } finally {
    try {
      await db.exec('rollback;');
    } catch {
      /* 연결이 끊긴 경우 */
    }
  }
  const oks = lines.filter((l) => l.startsWith('ok')).length;
  const notOks = lines.filter((l) => l.startsWith('not ok'));
  const plan = lines.find((l) => l.startsWith('1..'));
  const planned = plan ? Number(plan.slice(3)) : null;
  total += oks + notOks.length;
  failed += notOks.length;
  const planMismatch = planned !== null && planned !== oks + notOks.length;
  const bad = error || notOks.length > 0 || planMismatch;
  if (bad) failedFiles++;
  console.log(`${bad ? '✗' : '✓'} ${f}  (${oks}/${planned ?? oks + notOks.length})`);
  for (const l of lines) {
    if (l.startsWith('not ok') || (bad && l.trim().startsWith('#'))) console.log('    ' + l);
  }
  if (planMismatch) console.log(`    계획 ${planned}개 중 ${oks + notOks.length}개만 실행됨`);
  if (error) console.log(`    오류: ${error.message}${error.detail ? ' / ' + error.detail : ''}`);
}
await db.close();
console.log(`\n합계: 단언 ${total}개 중 실패 ${failed}개, 실패 파일 ${failedFiles}개`);
process.exit(failedFiles > 0 ? 1 : 0);
