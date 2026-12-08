// 자체 백업 (DESIGN 11.4). 운영 PC에서 작업 스케줄러로 매일 실행 + 마이그레이션 배포 직전에 실행.
//
//   npm run backup
//
// 결과
//   <BACKUP_DIR>/<YYYYMMDD-HHmm>/db.json.enc   public 전체 + auth.users/identities (AES-256-GCM 암호화)
//   <BACKUP_DIR>/<YYYYMMDD-HHmm>/manifest.json 테이블별 행 수, 첨부 목록(경로·크기·sha256), 마이그레이션 목록
//   <BACKUP_DIR>/attachments/<첨부 id>         첨부 미러 (추가만 하고 지우지 않음)
//
// 필요한 값 (.env.local, 운영 PC에서는 Windows 자격 증명 관리자 등 안전한 곳에서 주입)
//   SUPABASE_DB_URL          Session pooler 접속 문자열 (DB 비밀번호 포함)
//   BACKUP_PASSPHRASE        백업 암호화 비밀번호 (오너 보관). 없으면 실행하지 않는다 — 계정 비밀번호 해시가 들어 있기 때문
//   BACKUP_USER_EMAIL/PASSWORD  열람자(viewer) 백업 계정. 첨부 내려받기와 record_backup() 호출에 쓴다 (service 키 불필요)
//   BACKUP_DIR               기본값 ./backups
//
// Docker가 필요한 supabase db dump 대신 pg로 직접 읽는다. 복구는 scripts/restore-db.mjs, scripts/restore-storage.mjs.
import { createCipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from './lib/env.mjs';
import { PUBLIC_TABLES } from './backup-tables.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const fail = (msg) => { console.error(`백업 실패: ${msg}`); process.exit(1); };

if (!env.SUPABASE_DB_URL) fail('SUPABASE_DB_URL이 없습니다.');
if (!env.BACKUP_PASSPHRASE || env.BACKUP_PASSPHRASE.length < 12) fail('BACKUP_PASSPHRASE(12자 이상)가 없습니다. 계정 비밀번호 해시가 들어 있어 암호화 없이 저장하지 않습니다.');

const backupRoot = env.BACKUP_DIR ? (isAbsolute(env.BACKUP_DIR) ? env.BACKUP_DIR : join(root, env.BACKUP_DIR)) : join(root, 'backups');
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
const outDir = join(backupRoot, stamp);
const mirror = join(backupRoot, 'attachments');
mkdirSync(outDir, { recursive: true });
mkdirSync(mirror, { recursive: true });


const db = new pg.Client({ connectionString: env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const manifest = { created_at: now.toISOString(), tables: {}, attachments: [], migrations: [] };
const dump = { format: 'planningtool-backup-1', created_at: now.toISOString(), auth: {}, public: {}, sequences: {} };
try {
  await db.query('begin isolation level repeatable read read only'); // 한 시점의 일관된 스냅샷
  for (const t of ['users', 'identities']) {
    const { rows } = await db.query(`select * from auth.${t} order by created_at, id`);
    dump.auth[t] = rows;
    manifest.tables[`auth.${t}`] = rows.length;
  }
  for (const t of PUBLIC_TABLES) {
    const { rows } = await db.query(`select * from public.${t}`);
    dump.public[t] = rows;
    manifest.tables[`public.${t}`] = rows.length;
  }
  const seq = await db.query(`select sequencename as name, last_value from pg_sequences where schemaname = 'public'`);
  for (const s of seq.rows) dump.sequences[s.name] = s.last_value;
  const objs = await db.query(`select name, metadata->>'size' as size, metadata->>'mimetype' as mime, created_at from storage.objects where bucket_id = 'attachments' order by name`);
  manifest.storage_objects = objs.rows.length;
  try {
    manifest.migrations = (await db.query(`select version, name from supabase_migrations.schema_migrations order by version`)).rows;
  } catch { /* 이력 테이블이 없을 수 있음 */ }
  await db.query('commit');
} finally {
  await db.end();
}

// 암호화: scrypt(비밀번호, salt) → AES-256-GCM
const salt = randomBytes(16);
const iv = randomBytes(12);
const key = scryptSync(env.BACKUP_PASSPHRASE, salt, 32);
const cipher = createCipheriv('aes-256-gcm', key, iv);
const enc = Buffer.concat([cipher.update(JSON.stringify(dump)), cipher.final()]);
const header = Buffer.from(JSON.stringify({ v: 1, alg: 'aes-256-gcm', kdf: 'scrypt', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') }) + '\n');
writeFileSync(join(outDir, 'db.json.enc'), Buffer.concat([header, enc]));

// 첨부: viewer 백업 계정으로 내려받아 미러에 추가
let downloaded = 0;
if (env.BACKUP_USER_EMAIL && env.BACKUP_USER_PASSWORD) {
  const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email: env.BACKUP_USER_EMAIL, password: env.BACKUP_USER_PASSWORD });
  if (error) fail(`백업 계정 로그인 실패 (${error.message})`);
  for (const a of dump.public.attachments) {
    const file = join(mirror, a.id);
    let buf;
    if (!existsSync(file)) {
      const { data, error: e2 } = await sb.storage.from('attachments').download(a.storage_path);
      if (e2 || !data) fail(`첨부 내려받기 실패: ${a.storage_path}`);
      buf = Buffer.from(await data.arrayBuffer());
      writeFileSync(file, buf);
      downloaded++;
    } else {
      buf = readFileSync(file);
    }
    manifest.attachments.push({ id: a.id, storage_path: a.storage_path, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex') });
  }
  const { error: e3 } = await sb.rpc('record_backup');
  if (e3) console.warn(`경고: record_backup 호출 실패 (${e3.message})`);
  await sb.auth.signOut();
} else {
  console.warn('경고: BACKUP_USER_EMAIL/PASSWORD가 없어 첨부 미러와 마지막 백업 시각 기록을 건너뜁니다.');
  manifest.attachments_skipped = true;
}
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

// 보관: 최근 30개 + 월별 마지막 12개. 첨부 미러는 지우지 않는다.
const dirs = readdirSync(backupRoot).filter((n) => /^\d{8}-\d{4}$/.test(n)).sort().reverse();
const keep = new Set(dirs.slice(0, 30));
const months = new Map();
for (const d of dirs) if (!months.has(d.slice(0, 6))) months.set(d.slice(0, 6), d);
[...months.values()].slice(0, 12).forEach((d) => keep.add(d));
for (const d of dirs) if (!keep.has(d)) rmSync(join(backupRoot, d), { recursive: true, force: true });

console.log(`백업 완료: ${stamp} — ${Object.entries(manifest.tables).map(([k, v]) => `${k} ${v}`).join(', ')}; 첨부 새로 받음 ${downloaded}개`);
