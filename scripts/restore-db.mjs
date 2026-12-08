// 백업 복구 (DESIGN 11.5). 새 Supabase 프로젝트에 마이그레이션을 먼저 적용한 뒤(npm run db:push) 실행한다.
//
//   node scripts/restore-db.mjs <백업 폴더> --target-env=RESTORE_DB_URL [--yes]
//
// - 대상 접속 문자열은 환경 변수 이름으로 받는다(기본 RESTORE_DB_URL). 값은 출력하지 않는다.
// - 대상 DB의 public 테이블이 비어 있어야 한다 (덮어쓰기 방지).
// - session_replication_role = replica 로 트리거(불변·동결·가입 코드)를 끄고 auth → public 순서로 넣은 뒤 시퀀스를 맞춘다.
// - 한 트랜잭션: 중간에 실패하면 아무것도 들어가지 않는다.
// 첨부 파일은 이어서 scripts/restore-storage.mjs 로 올린다.
import { createDecipheriv, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadEnv } from './lib/env.mjs';
import { PUBLIC_TABLES } from './backup-tables.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const dir = process.argv[2];
const targetVar = process.argv.find((a) => a.startsWith('--target-env='))?.slice(13) ?? 'RESTORE_DB_URL';
const fail = (m) => { console.error(`복구 실패: ${m}`); process.exit(1); };
if (!dir) fail('백업 폴더를 지정하세요.');
if (!env[targetVar]) fail(`${targetVar}가 없습니다.`);
if (env[targetVar] === env.SUPABASE_DB_URL && !process.argv.includes('--yes')) fail('대상이 SUPABASE_DB_URL과 같습니다. 정말 같은 프로젝트에 복구하려면 --yes를 붙이세요.');
if (!env.BACKUP_PASSPHRASE) fail('BACKUP_PASSPHRASE가 없습니다.');

export function decryptBackup(buf, passphrase) {
  const nl = buf.indexOf(0x0a);
  const h = JSON.parse(buf.subarray(0, nl).toString('utf8'));
  const key = scryptSync(passphrase, Buffer.from(h.salt, 'base64'), 32);
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(h.iv, 'base64'));
  d.setAuthTag(Buffer.from(h.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(nl + 1)), d.final()]).toString('utf8'));
}

let dump;
try {
  dump = decryptBackup(readFileSync(join(dir, 'db.json.enc')), env.BACKUP_PASSPHRASE);
} catch {
  fail('백업을 풀 수 없습니다 (비밀번호가 다르거나 파일이 손상됨).');
}

const db = new pg.Client({ connectionString: env[targetVar], ssl: { rejectUnauthorized: false } });
await db.connect();

async function insertRows(schema, table, rows) {
  if (!rows.length) return;
  const meta = (await db.query(
    `select column_name, is_generated, identity_generation from information_schema.columns where table_schema = $1 and table_name = $2`,
    [schema, table])).rows;
  const insertCols = meta.filter((m) => m.is_generated === 'NEVER' && m.column_name in rows[0]).map((m) => m.column_name);
  const ident = meta.some((m) => m.identity_generation === 'ALWAYS');
  for (const r of rows) {
    const vals = insertCols.map((c) => (r[c] !== null && typeof r[c] === 'object' && !(r[c] instanceof Date) ? JSON.stringify(r[c]) : r[c]));
    await db.query(
      `insert into ${schema}.${table} (${insertCols.map((c) => `"${c}"`).join(', ')}) ${ident ? 'overriding system value' : ''} values (${insertCols.map((_, i) => `$${i + 1}`).join(', ')})`,
      vals,
    );
  }
}

try {
  const { rows } = await db.query(`select (select count(*) from public.builds) + (select count(*) from public.documents) + (select count(*) from public.profiles) as n`);
  if (Number(rows[0].n) > 0) fail('대상 DB에 이미 데이터가 있습니다. 빈 프로젝트에만 복구합니다.');
  await db.query('begin');
  await db.query('set local session_replication_role = replica');
  // app_meta·app_settings는 마이그레이션이 만든 기본 행을 지우고 백업 값으로
  await db.query('delete from public.app_meta');
  await db.query('delete from public.app_settings');
  await insertRows('auth', 'users', dump.auth.users);
  await insertRows('auth', 'identities', dump.auth.identities);
  for (const t of PUBLIC_TABLES) await insertRows('public', t, dump.public[t]);
  for (const [name, last] of Object.entries(dump.sequences)) {
    if (last !== null) await db.query(`select setval($1, $2, true)`, [`public.${name}`, last]);
  }
  await db.query('commit');
  console.log(`복구 완료: ${Object.entries(dump.public).map(([k, v]) => `${k} ${v.length}`).join(', ')}, 계정 ${dump.auth.users.length}`);
  console.log('다음: node scripts/restore-storage.mjs 로 첨부를 올리고, 기존 계정으로 로그인해 확인하세요.');
} catch (e) {
  await db.query('rollback').catch(() => {});
  fail(e.message);
} finally {
  await db.end();
}
