// DB와 Storage의 암호화 백업. 완성된 폴더 이름은 복구 스크립트에 넘길 수 있다.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from './lib/env.mjs';
import { openRemotePg } from './lib/pg.mjs';
import { BACKUP_TABLES } from './backup-tables.mjs';
import { archiveCrypto, backupPassword, readArchive, writeArchive } from './lib/backup-crypto.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const backupRoot = resolve(root, env.BACKUP_DIR || 'backups');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const snapshotName = /^backup-[0-9TZ-]+(?:-dbonly)?$/;

function retainSnapshots(password, current) {
  const folders = readdirSync(backupRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && snapshotName.test(entry.name) && existsSync(join(backupRoot, entry.name, 'manifest.json.enc')))
    .map((entry) => entry.name).sort().reverse();
  const monthly = new Map();
  for (const name of folders) if (!monthly.has(name.slice(7, 14))) monthly.set(name.slice(7, 14), name);
  const keep = new Set([current, ...folders.slice(0, 30), ...[...monthly.values()].slice(0, 12)]);
  const retained = [...keep];
  for (const name of retained) {
    const source = readArchive(join(backupRoot, name), password).manifest.db_ref;
    if (source) keep.add(source);
  }
  for (const name of folders) {
    const path = resolve(backupRoot, name);
    if (!keep.has(name) && dirname(path) === backupRoot) rmSync(path, { recursive: true });
  }
}

async function backup() {
  const password = await backupPassword();
  if (process.argv.includes('--check-secret')) { console.log('현재 실행 계정에서 백업 암호 조회 성공'); return; }
  const dbOnly = process.argv.includes('--db-only');
  if (!env.BACKUP_USER_EMAIL || !env.BACKUP_USER_PASSWORD) {
    throw new Error('백업 시각을 기록하려면 BACKUP_USER_EMAIL과 BACKUP_USER_PASSWORD가 필요합니다.');
  }
  mkdirSync(backupRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `backup-${stamp}${dbOnly ? '-dbonly' : ''}`;
  const output = join(backupRoot, name);
  const partial = output + '.partial';
  const previousName = readdirSync(backupRoot).filter((file) => snapshotName.test(file)
    && (!file.endsWith('-dbonly') || dbOnly) && existsSync(join(backupRoot, file, 'manifest.json.enc'))).sort().at(-1);
  const previous = previousName ? readArchive(join(backupRoot, previousName), password) : null;
  const manifest = { kind: dbOnly ? 'db_only' : 'full', created_at: new Date().toISOString(), attachments: [] };
  const db = await openRemotePg(env);
  let dump;
  let attachments;
  try {
    await db.query('begin isolation level repeatable read read only');
    const { rows: [markers] } = await db.query(`
      select coalesce((select max(id) from public.change_log),0)::text as last_change_id,
        (select md5(coalesce(string_agg((to_jsonb(u)-'last_sign_in_at'-'updated_at')::text,'' order by u.id),'')) from auth.users u) as auth_fingerprint,
        (select md5(coalesce(string_agg((to_jsonb(i)-'last_sign_in_at'-'updated_at')::text,'' order by i.id),'')) from auth.identities i) as identity_fingerprint,
        (select md5(coalesce(string_agg(to_jsonb(r)::text,'' order by r.id),'')) from app.password_resets r) as reset_fingerprint,
        (select max(version) from supabase_migrations.schema_migrations) as schema_version
    `);
    Object.assign(manifest, markers);
    if (previous && Object.keys(markers).every((key) => markers[key] === previous.manifest[key])) {
      manifest.db_ref = previous.manifest.db_ref ?? previousName;
    } else {
      dump = { format: 'planningtool-backup-2', auth: {}, public: {}, app: {}, sequences: {} };
      for (const qualified of ['auth.users', 'auth.identities', ...BACKUP_TABLES]) {
        const [schema, table] = qualified.split('.');
        dump[schema][table] = (await db.query(`select * from ${qualified}`)).rows;
      }
      const { rows } = await db.query(`select sequencename, last_value from pg_sequences where schemaname = 'public'`);
      for (const row of rows) dump.sequences[row.sequencename] = row.last_value;
    }
    if (!dbOnly) {
      attachments = (await db.query('select id, storage_path, mime, size_bytes from public.attachments order by id')).rows;
    }
    await db.query('commit');
  } finally { await db.end(); }

  const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  let partialCreated = false;
  try {
    const { error: authError } = await sb.auth.signInWithPassword({ email: env.BACKUP_USER_EMAIL, password: env.BACKUP_USER_PASSWORD });
    if (authError) throw new Error('백업 계정 로그인 실패');
    mkdirSync(partial);
    partialCreated = true;
    const writer = writeArchive(partial, archiveCrypto(password));
    if (dump) writer.json('db.json.enc', dump);
    if (attachments) {
      mkdirSync(join(partial, 'attachments'));
      const old = new Map((previous?.manifest.attachments ?? []).map((item) => [item.id, item]));
      for (const entry of attachments) {
        const saved = old.get(entry.id);
        let bytes;
        if (saved && saved.storage_path === entry.storage_path && Number(saved.size_bytes) === Number(entry.size_bytes)) {
          bytes = previous.attachment(entry.id);
          if (digest(bytes) !== saved.sha256) throw new Error(`기존 백업의 첨부 해시 불일치: ${entry.id}`);
        } else {
          const { data, error } = await sb.storage.from('attachments').download(entry.storage_path);
          if (error || !data) throw new Error(`첨부 내려받기 실패: ${entry.id}`);
          bytes = Buffer.from(await data.arrayBuffer());
        }
        if (bytes.length !== Number(entry.size_bytes)) throw new Error(`첨부 크기 불일치: ${entry.id}`);
        writer.bytes(`attachments/${entry.id}.enc`, bytes);
        manifest.attachments.push({ ...entry, sha256: digest(bytes) });
      }
    }
    writer.manifest(manifest);
    const verified = readArchive(partial, password);
    verified.dump();
    if (verified.manifest.attachments.length !== (attachments?.length ?? 0)
      || verified.manifest.attachments.some((item) => digest(verified.attachment(item.id)) !== item.sha256)) {
      throw new Error('백업 첨부 검증 실패');
    }
    renameSync(partial, output);
    const { error } = await sb.rpc('record_backup_v2', { p_kind: manifest.kind });
    if (error) throw new Error(`백업 ${basename(output)} 게시 완료, DB 백업 기록 실패`);
    try { retainSnapshots(password, name); }
    catch { console.warn('백업 게시 완료. 기존 스냅샷을 확인할 수 없어 보관 기간 정리를 건너뛰었습니다.'); }
    console.log(`백업 완료: ${name}, 첨부 ${manifest.attachments.length}개`);
  } finally {
    if (partialCreated && existsSync(partial)) rmSync(partial, { recursive: true });
    await sb.auth.signOut().catch(() => {});
  }
}

try { await backup(); } catch (error) { console.error(`백업 실패: ${error.message}`); process.exitCode = 1; }
