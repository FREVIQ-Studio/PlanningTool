// 개발 DB에 로컬 마이그레이션을 순서대로 적용한다. 비밀은 이 프로세스 안에서만 읽는다.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadEnv } from './lib/env.mjs';
import { openRemotePg } from './lib/pg.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'supabase', 'migrations');
const migrations = readdirSync(dir).sort().flatMap((file) => {
  const match = /^(\d{14})_([\w-]+)\.sql$/.exec(file);
  return match ? [{ file, version: match[1], name: match[2] }] : [];
});
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');

async function push() {
  if (args.some((arg) => arg !== '--dry-run')) throw new Error('지원하는 옵션은 --dry-run입니다.');
  const db = await openRemotePg(loadEnv(root));
  try {
    await db.query("select pg_advisory_lock(hashtext('planningtool_migrations'))");
    const { rows: [state] } = await db.query("select to_regclass('supabase_migrations.schema_migrations') as history");
    if (!state.history && !dryRun) {
      await db.query(`create schema if not exists supabase_migrations;
        create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text)`);
    }
    const applied = state.history
      ? new Set((await db.query('select version from supabase_migrations.schema_migrations order by version')).rows.map(({ version }) => version))
      : new Set();
    const local = new Set(migrations.map(({ version }) => version));
    if ([...applied].some((version) => !local.has(version))) throw new Error('원격에만 있는 마이그레이션이 있습니다. 이력을 확인하세요.');
    if (local.size !== migrations.length) throw new Error('로컬 마이그레이션 번호가 중복되었습니다.');
    const pending = migrations.filter(({ version }) => !applied.has(version));
    const latest = [...applied].at(-1);
    if (latest && pending.some(({ version }) => version < latest)) throw new Error('로컬 번호가 원격 이력보다 앞섭니다. 번호를 확인하세요.');
    for (const { file, version, name } of pending) {
      if (dryRun) { console.log(`적용 예정: ${file}`); continue; }
      const sql = readFileSync(join(dir, file), 'utf8');
      await db.query('begin');
      try {
        await db.query(sql);
        await db.query('insert into supabase_migrations.schema_migrations(version, name, statements) values ($1, $2, $3)',
          [version, name, [sql]]);
        await db.query('commit');
      } catch (error) {
        await db.query('rollback');
        throw new Error(`${file} 적용 실패 (${error.code ?? 'UNKNOWN'}): ${error.message}`);
      }
      console.log(`적용 완료: ${file}`);
    }
    if (!pending.length) console.log('원격에 모든 로컬 마이그레이션이 적용되어 있습니다.');
  } finally { await db.end(); }
}
try { await push(); } catch (error) { console.error(error.message); process.exitCode = 1; }
