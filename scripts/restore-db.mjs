// 외래 키 순서로 v1/v2 DB 스냅샷을 빈 개발·복구 프로젝트에 복원한다.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib/env.mjs';
import { openRemotePg } from './lib/pg.mjs';
import { BACKUP_TABLES } from './backup-tables.mjs';
import { backupPassword, readArchive } from './lib/backup-crypto.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const dir = process.argv[2];
const targetVar = process.argv.find((arg) => arg.startsWith('--target-env='))?.slice(13) ?? 'RESTORE_DB_URL';
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';

async function insertRows(db, qualified, rows) {
  if (!rows?.length) return;
  const [schema, name] = qualified.split('.');
  const meta = (await db.query(`select column_name, is_generated, identity_generation, data_type
    from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position`,
  [schema, name])).rows;
  for (const row of rows) {
    const columns = meta.filter((column) => column.is_generated === 'NEVER' && Object.hasOwn(row, column.column_name));
    const values = columns.map((column) => {
      const value = row[column.column_name];
      return value != null && ['json', 'jsonb'].includes(column.data_type) ? JSON.stringify(value) : value;
    });
    const override = columns.some((column) => column.identity_generation === 'ALWAYS') ? 'overriding system value' : '';
    await db.query(`insert into ${quote(schema)}.${quote(name)} (${columns.map((column) => quote(column.column_name)).join(', ')})
      ${override} values (${columns.map((_column, index) => '$' + (index + 1)).join(', ')})`, values);
  }
}

async function restore() {
  if (!dir || !env[targetVar]) throw new Error('백업 폴더와 대상 DB 환경 변수를 지정하세요.');
  if (env[targetVar] === env.SUPABASE_DB_URL && !process.argv.includes('--yes')) {
    throw new Error('대상이 개발 프로젝트와 같습니다. 같은 대상 복구를 확인했으면 --yes를 지정하세요.');
  }
  let dump;
  try { dump = readArchive(resolve(dir), await backupPassword()).dump(); }
  catch { throw new Error('백업을 읽을 수 없습니다. 자격 증명, 참조 폴더와 파일 무결성을 확인하세요.'); }
  if (!['planningtool-backup-1', 'planningtool-backup-2'].includes(dump.format)) throw new Error('지원하지 않는 백업 형식입니다.');
  const db = await openRemotePg(env, targetVar);
  try {
    await db.query('begin');
    await db.query('lock table public.profiles, public.documents, public.builds in exclusive mode');
    const { rows: [{ n }] } = await db.query(`select (select count(*) from public.builds) +
        (select count(*) from public.documents) + (select count(*) from public.profiles) as n`);
    if (Number(n)) throw new Error('대상 DB에 데이터가 있습니다. 빈 프로젝트에만 복구합니다.');
    await db.query('set local session_replication_role = replica');
    // 마이그레이션이 넣은 기본 행(앱 설정, v0.3 기본 템플릿·직군)은 백업 값으로 바꾼다.
    await db.query('delete from public.app_meta; delete from public.app_settings; delete from public.doc_templates; delete from public.discipline_settings;');
    for (const qualified of ['auth.users', 'auth.identities', ...BACKUP_TABLES]) {
      const [schema, table] = qualified.split('.');
      await insertRows(db, qualified, dump[schema]?.[table]);
    }
    await db.query('set local session_replication_role = origin');
    await db.query('select app.normalize_password_resets()');
    await db.query(`update app.storage_usage_cache set bytes = (select coalesce(sum(size_bytes), 0) from public.attachments), measured_at = now()`);
    await db.query(`update app.db_size_cache set bytes = pg_database_size(current_database()), measured_at = now()`);
    for (const [name, last] of Object.entries(dump.sequences)) {
      if (last !== null) await db.query('select setval($1, $2, true)', [`public.${quote(name)}`, last]);
    }
    if (!dump.public?.doc_links) {
      await db.query("do $$ begin if to_regprocedure('app.backfill_doc_links()') is not null then perform app.backfill_doc_links(); end if; end $$");
    }
    await db.query('commit');
    console.log(`DB 복구 완료. 계정 ${dump.auth.users.length}명.`);
  } catch (error) {
    await db.query('rollback').catch(() => {});
    throw error;
  } finally { await db.end(); }
}
try { await restore(); } catch (error) { console.error(`복구 실패: ${error.code ?? error.message}`); process.exitCode = 1; }
