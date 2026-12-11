// 클라우드 → 서버 PC Folio 데이터 옮기기 (docs/design/folio-server-design.md 6.2)
//
// 이 PC(개발 PC)에서:
//   1. exportCloud    클라우드 DB를 읽기 전용으로 읽어 내보내기 폴더를 만든다(앱 데이터, 계정 필요한 열, 첨부 메타, 첨부 파일).
//                     세션·갱신 토큰은 옮기지 않는다(모두 다시 로그인).
//   2. loadExport     이 PC의 시험 스택(부트스트랩·마이그레이션을 마친 빈 Folio DB)에 넣고 행 수·첨부 해시를 대조한다.
//   3. makeBundle     그 DB를 pg_dump -Fc로 떠서 첨부와 함께 오너 백업 공개 키(age)로 암호화한 "이전 묶음"을 만든다.
//                     비밀번호 해시가 들어 있으므로 묶음은 오너 복구 키로만 열린다.
// 서버 PC에서(messenger.bat → "Folio 데이터 가져오기"):
//   4. importBundle   오너 암호로 복구 키를 열어 묶음을 풀고, 빈 Folio DB에 되살린 뒤 첨부를 넣고 같은 점검을 한다.
//
// 비밀(DB 주소, 백업 계정 비밀번호, 오너 암호)은 출력·명령줄·로그에 두지 않는다.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import pg from 'pg';
import { databaseExists, dumpDb, pgArgs, restoreDb, run, tool, urlWith } from '../../../folio/src/ops/dbops';
import { BUCKET_RE, checkObjectName } from '../../../folio/src/storage/paths';
import * as age from './age';

export const BUNDLE_KIND = 'folio-migration';

/** 옮기는 계정 열(Supabase auth.users와 Folio auth.users 모두에 있는 것만). 토큰·세션 열은 옮기지 않는다 */
export const AUTH_USER_COLUMNS = [
  'instance_id', 'id', 'aud', 'role', 'email', 'encrypted_password', 'email_confirmed_at', 'invited_at', 'last_sign_in_at',
  'raw_app_meta_data', 'raw_user_meta_data', 'is_super_admin', 'created_at', 'updated_at', 'phone', 'phone_confirmed_at',
  'banned_until', 'deleted_at', 'is_anonymous',
] as const;
export const BUCKET_COLUMNS = ['id', 'name', 'owner', 'owner_id', 'public', 'file_size_limit', 'allowed_mime_types', 'created_at', 'updated_at'] as const;
export const OBJECT_COLUMNS = ['id', 'bucket_id', 'name', 'owner', 'owner_id', 'metadata', 'user_metadata', 'version', 'created_at', 'updated_at', 'last_accessed_at'] as const;
/** 행 수를 대조하는 앱 밖 표 */
const EXTRA_COUNTED = ['auth.users', 'storage.buckets', 'storage.objects'];

export interface FileEntry { bucket: string; name: string; size: number; sha256: string }
export interface ExportInfo {
  kind: 'folio-export';
  version: 1;
  created_at: string;
  source_host: string;
  /** 앱 표(app, public)와 EXTRA_COUNTED의 행 수 */
  counts: Record<string, number>;
  migrations: string[];
  change_log_max: number | null;
  files: FileEntry[];
  /** 구조·권한 지문(schemaFingerprint) */
  schema: string[];
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const qualified = (t: string) => t.split('.').map(q).join('.');
const sqlPath = (p: string) => `'${resolve(p).replace(/\\/g, '/').replace(/'/g, "''")}'`;

function storagePath(root: string, bucket: string, name: string): string {
  if (!BUCKET_RE.test(bucket) || checkObjectName(name) === null) throw new Error(`첨부 경로가 앱 모양이 아닙니다: ${bucket}/${name}`);
  return join(root, bucket, ...name.split('/'));
}

/** 앱 표 목록(app, public) */
async function appTables(c: pg.Client): Promise<string[]> {
  const r = await c.query(`select format('%s.%s', schemaname, tablename) t from pg_tables where schemaname in ('app', 'public') order by 1`);
  return r.rows.map((x) => x.t as string);
}

async function counts(c: pg.Client, tables: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of [...tables, ...EXTRA_COUNTED]) out[t] = Number((await c.query(`select count(*)::bigint n from ${qualified(t)}`)).rows[0].n);
  return out;
}

async function changeLogMax(c: pg.Client): Promise<number | null> {
  const has = (await c.query(`select to_regclass('public.change_log') t`)).rows[0].t;
  if (!has) return null;
  const v = (await c.query(`select max(id) m from public.change_log`)).rows[0].m;
  return v === null ? null : Number(v);
}

// ── 구조·권한 지문 ─────────────────────────────────
/** 앱 역할만 본다(클라우드에만 있는 관리 역할·소유자 차이는 비교하지 않는다) */
const APP_ROLES = ['anon', 'authenticated', 'service_role', 'PUBLIC'];
const aclSql = (col: string) => `coalesce((select string_agg(case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || ':' || a.privilege_type, ',' order by 1)
  from aclexplode(${col}) a where (case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end) = any($1)), '')`;

/**
 * 앱 스키마(app, public)와 storage.objects 정책의 구조·권한을 한 줄씩 적는다. 클라우드와 서버가 같아야 한다.
 * 표·열·함수(보안 정의자, search_path, 실행 권한)·RLS·정책·트리거·뷰 권한
 */
export async function schemaFingerprint(c: pg.Client): Promise<string[]> {
  const lines: string[] = [];
  const add = (prefix: string, rows: { l: string }[]) => { for (const r of rows) lines.push(`${prefix} ${r.l}`); };
  add('rel', (await c.query(`select n.nspname || '.' || c.relname || ' ' || c.relkind::text || ' rls=' || c.relrowsecurity || ' force=' || c.relforcerowsecurity || ' acl=' || ${aclSql('c.relacl')} l
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('app', 'public') and c.relkind in ('r', 'v', 'm', 'p', 'S')`, [APP_ROLES])).rows);
  add('col', (await c.query(`select n.nspname || '.' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end || ' acl=' || ${aclSql('a.attacl')} l
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('app', 'public') and c.relkind in ('r', 'v', 'm', 'p') and a.attnum > 0 and not a.attisdropped`, [APP_ROLES])).rows);
  add('fn', (await c.query(`select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || pg_get_function_result(p.oid)
      || ' secdef=' || p.prosecdef || ' vol=' || p.provolatile::text || ' cfg=' || coalesce(array_to_string(p.proconfig, ';'), '') || ' acl=' || ${aclSql("coalesce(p.proacl, acldefault('f', p.proowner))")} l
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('app', 'public') and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`, [APP_ROLES])).rows);
  add('pol', (await c.query(`select n.nspname || '.' || c.relname || ' ' || p.polname || ' ' || p.polcmd::text || ' ' || p.polpermissive::text
      || ' to=' || (select string_agg(case when r = 0 then 'public' else pg_get_userbyid(r) end, ',' order by 1) from unnest(p.polroles) r) l
    from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('app', 'public') or (n.nspname = 'storage' and c.relname = 'objects')`)).rows);
  add('trg', (await c.query(`select n.nspname || '.' || c.relname || ' ' || t.tgname || ' ' || pn.nspname || '.' || pp.proname || ' en=' || t.tgenabled::text l
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace join pg_proc pp on pp.oid = t.tgfoid join pg_namespace pn on pn.oid = pp.pronamespace
    where not t.tgisinternal and n.nspname in ('app', 'public')`)).rows);
  return lines.sort();
}

/** 서버에만 있어도 되는 객체(Folio 서버 전용 마이그레이션) */
export const FOLIO_ONLY = /^(fn|trg) \S*folio_|^trg \S+ \S*folio_/;

/** 지문 차이(한쪽에만 있는 줄) */
export function fingerprintDiff(want: string[], have: string[]): { missing: string[]; extra: string[] } {
  const h = new Set(have);
  const w = new Set(want);
  return { missing: want.filter((l) => !h.has(l)), extra: have.filter((l) => !w.has(l)) };
}

// ── 1. 클라우드 내보내기 (이 PC) ───────────────────────────
export type FileSource =
  | { kind: 'dir'; dir: string }
  /** 클라우드 Storage를 백업 계정(열람자)으로 받는다. 일일 백업과 같은 방식 */
  | { kind: 'supabase'; url: string; key: string; email: string; password: string };

export interface ExportOptions {
  srcUrl: string;
  /** 원본 DB CA(있으면 verify-full) */
  caFile?: string;
  pgBin: string;
  out: string;
  files: FileSource;
  now?: Date;
}

function sslEnv(o: ExportOptions): NodeJS.ProcessEnv {
  return o.caFile ? { PGSSLMODE: 'verify-full', PGSSLROOTCERT: o.caFile } : {};
}

async function downloader(src: FileSource): Promise<(bucket: string, name: string) => Promise<Buffer>> {
  if (src.kind === 'dir') return async (b, n) => readFileSync(storagePath(src.dir, b, n));
  const base = src.url.replace(/\/$/, '');
  const r = await fetch(`${base}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: src.key, 'content-type': 'application/json' }, body: JSON.stringify({ email: src.email, password: src.password }),
  });
  // 로그인은 한 번만(계정 잠금 방지). 응답 본문은 출력하지 않는다
  if (!r.ok) throw new Error(`원본 백업 계정 로그인 실패(${r.status})`);
  const token = ((await r.json()) as { access_token: string }).access_token;
  return async (b, n) => {
    const path = [b, ...n.split('/')].map(encodeURIComponent).join('/');
    const res = await fetch(`${base}/storage/v1/object/authenticated/${path}`, { headers: { apikey: src.key, authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`첨부 받기 실패(${res.status}): ${b}/${n}`);
    return Buffer.from(await res.arrayBuffer());
  };
}

export async function exportCloud(o: ExportOptions): Promise<{ out: string; tables: number; rows: number; files: number; bytes: number }> {
  if (existsSync(o.out)) throw new Error('내보내기 폴더가 이미 있습니다. 새 폴더를 주세요.');
  mkdirSync(o.out, { recursive: true });
  const ok = { ...sslEnv(o) };
  const client = new pg.Client({
    connectionString: o.srcUrl,
    ...(o.caFile ? { ssl: { ca: readFileSync(o.caFile, 'utf8'), rejectUnauthorized: true } } : {}),
    application_name: 'folio-export',
  });
  await client.connect();
  try {
    // 읽기 전용은 세션 안에서 건다(풀러는 PGOPTIONS를 무시한다). 한 스냅숏에서 읽는다
    await client.query(`set default_transaction_read_only = on`);
    await client.query(`begin isolation level repeatable read read only`);
    const tables = await appTables(client);
    const n = await counts(client, tables);
    const migrations = (await client.query(`select version from supabase_migrations.schema_migrations order by version`)).rows.map((r) => r.version as string);
    const clMax = await changeLogMax(client);
    const schema = await schemaFingerprint(client);
    const objects = (await client.query(`select bucket_id, name, coalesce((metadata->>'size')::bigint, -1) size from storage.objects order by bucket_id, name`)).rows as { bucket_id: string; name: string; size: string }[];
    await client.query('commit');

    // 앱 데이터(pg_dump는 스스로 READ ONLY 트랜잭션으로 읽는다)
    const { args, env } = pgArgs(o.srcUrl);
    await run(tool(o.pgBin, 'pg_dump'), ['--data-only', '--quote-all-identifiers', '--no-password', '-n', 'app', '-n', 'public', '-f', join(o.out, 'data-app.sql'), ...args], { ...env, ...ok });
    // 계정·첨부 메타: 필요한 열만 CSV로
    const psql = tool(o.pgBin, 'psql');
    const copyOut = async (sql: string, file: string) => {
      await run(psql, ['-X', '-q', '--no-password', '-v', 'ON_ERROR_STOP=1', '-c', 'set default_transaction_read_only = on', '-c', `\\copy (${sql}) to ${sqlPath(join(o.out, file))} csv header`, ...args], { ...env, ...ok });
    };
    await copyOut(`select ${AUTH_USER_COLUMNS.map(q).join(', ')} from auth.users order by id`, 'auth-users.csv');
    await copyOut(`select ${BUCKET_COLUMNS.map(q).join(', ')} from storage.buckets order by id`, 'storage-buckets.csv');
    await copyOut(`select ${OBJECT_COLUMNS.map(q).join(', ')} from storage.objects order by bucket_id, name`, 'storage-objects.csv');

    // 첨부 파일
    const get = await downloader(o.files);
    const files: FileEntry[] = [];
    let bytes = 0;
    for (const ob of objects) {
      const buf = await get(ob.bucket_id, ob.name);
      if (Number(ob.size) >= 0 && buf.length !== Number(ob.size)) throw new Error(`첨부 크기가 메타와 다릅니다: ${ob.bucket_id}/${ob.name}`);
      const dest = storagePath(join(o.out, 'files'), ob.bucket_id, ob.name);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, buf, { flag: 'wx' });
      files.push({ bucket: ob.bucket_id, name: ob.name, size: buf.length, sha256: sha256(buf) });
      bytes += buf.length;
    }
    const info: ExportInfo = {
      kind: 'folio-export', version: 1, created_at: (o.now ?? new Date()).toISOString(), source_host: new URL(o.srcUrl).hostname,
      counts: n, migrations, change_log_max: clMax, files, schema,
    };
    writeFileSync(join(o.out, 'export.json'), JSON.stringify(info, null, 2));
    return { out: o.out, tables: tables.length, rows: Object.values(n).reduce((a, b) => a + b, 0), files: files.length, bytes };
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * 설계 6.3의 4번: 덤프 뒤 원본에 새 쓰기가 없었는지(change_log 최대 id가 그대로인지) 읽기 전용으로 확인한다.
 * 다르면 내보내기를 다시 해야 한다.
 */
export async function cloudUnchanged(o: { srcUrl: string; caFile?: string; exportDir: string }): Promise<{ ok: boolean; export_max: number | null; now_max: number | null }> {
  const info = readExport(o.exportDir);
  const client = new pg.Client({
    connectionString: o.srcUrl,
    ...(o.caFile ? { ssl: { ca: readFileSync(o.caFile, 'utf8'), rejectUnauthorized: true } } : {}),
    application_name: 'folio-export',
  });
  await client.connect();
  try {
    await client.query(`set default_transaction_read_only = on`);
    const now = await changeLogMax(client);
    return { ok: now === info.change_log_max, export_max: info.change_log_max, now_max: now };
  } finally {
    await client.end().catch(() => {});
  }
}

export function readExport(dir: string): ExportInfo {
  const info = JSON.parse(readFileSync(join(dir, 'export.json'), 'utf8')) as ExportInfo;
  if (info?.kind !== 'folio-export' || info.version !== 1) throw new Error('내보내기 폴더가 아닙니다(export.json).');
  return info;
}

// ── 점검 ──────────────────────────────────────────
export interface CheckResult { ok: boolean; problems: string[]; tables: number; rows: number; files: number }

/** DB 행 수·마이그레이션·첨부 해시를 기대값과 대조한다 */
export async function checkTarget(c: pg.Client, want: { counts: Record<string, number>; migrations: string[]; files: FileEntry[]; schema?: string[] }, storageDir: string): Promise<CheckResult> {
  const problems: string[] = [];
  if (want.schema) {
    const d = fingerprintDiff(want.schema, await schemaFingerprint(c));
    for (const l of d.missing) problems.push(`구조·권한이 원본과 다름(원본에만): ${l}`);
    // Folio 서버 전용 마이그레이션(20261216…)이 만든 객체는 이름에 folio_가 들어 있다(예: change_log 알림 트리거)
    for (const l of d.extra) if (!FOLIO_ONLY.test(l)) problems.push(`구조·권한이 원본과 다름(대상에만): ${l}`);
  }
  const tables = await appTables(c);
  const wantTables = Object.keys(want.counts).filter((t) => !EXTRA_COUNTED.includes(t));
  for (const t of wantTables) if (!tables.includes(t)) problems.push(`표 없음: ${t}`);
  for (const t of tables) if (!(t in want.counts)) problems.push(`원본에 없는 표: ${t}`);
  const have = await counts(c, tables.filter((t) => t in want.counts));
  for (const [t, n] of Object.entries(want.counts)) {
    if (t in have && have[t] !== n) problems.push(`행 수 다름: ${t} ${have[t]}/${n}`);
  }
  const versions = new Set((await c.query(`select version from supabase_migrations.schema_migrations`)).rows.map((r) => r.version as string));
  const missing = want.migrations.filter((v) => !versions.has(v));
  if (missing.length) problems.push(`대상에 없는 마이그레이션: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ' …' : ''}`);
  const rows = (await c.query(`select bucket_id, name from storage.objects`)).rows as { bucket_id: string; name: string }[];
  const listed = new Set(rows.map((r) => `${r.bucket_id}/${r.name}`));
  for (const f of want.files) {
    if (!listed.has(`${f.bucket}/${f.name}`)) problems.push(`첨부 메타 없음: ${f.bucket}/${f.name}`);
    const p = storagePath(storageDir, f.bucket, f.name);
    if (!existsSync(p)) { problems.push(`첨부 파일 없음: ${f.bucket}/${f.name}`); continue; }
    const b = readFileSync(p);
    if (b.length !== f.size || sha256(b) !== f.sha256) problems.push(`첨부 해시 다름: ${f.bucket}/${f.name}`);
  }
  return { ok: problems.length === 0, problems: problems.slice(0, 50), tables: tables.length, rows: Object.values(have).reduce((a, b) => a + b, 0), files: want.files.length };
}

async function withDb<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, application_name: 'folio-migrate' });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
  }
}

async function assertEmptyTarget(dbUrl: string): Promise<void> {
  await withDb(dbUrl, async (c) => {
    const users = Number((await c.query(`select count(*)::int n from auth.users`)).rows[0].n);
    const objects = Number((await c.query(`select count(*)::int n from storage.objects`)).rows[0].n);
    if (users || objects) throw new Error(`대상 Folio DB가 비어 있지 않습니다(계정 ${users}, 첨부 ${objects}). 새로 설치한 서버에만 넣습니다.`);
  });
}

function assertEmptyStorage(storageDir: string, files: FileEntry[]): void {
  for (const f of files) {
    if (existsSync(storagePath(storageDir, f.bucket, f.name))) throw new Error(`저장 폴더에 같은 첨부가 이미 있습니다: ${f.bucket}/${f.name}`);
  }
}

// ── 2. 이 PC 시험 스택에 넣기 ─────────────────────────
export interface LoadOptions { adminUrl: string; pgBin: string; dbName: string; exportDir: string; storageDir: string }

/**
 * 부트스트랩·마이그레이션을 마친 빈 Folio DB에 내보내기를 넣는다(슈퍼유저, 한 트랜잭션).
 * 마이그레이션이 넣은 기본 행은 비우고 원본 행으로 채운다. 트리거·외래 키 검사는 replica 모드로 끈다(원본이 이미 맞다).
 */
export async function loadExport(o: LoadOptions): Promise<CheckResult> {
  const info = readExport(o.exportDir);
  const dbUrl = urlWith(o.adminUrl, { db: o.dbName });
  await assertEmptyTarget(dbUrl);
  assertEmptyStorage(o.storageDir, info.files);
  const tables = await withDb(dbUrl, (c) => appTables(c));
  const script = join(o.exportDir, 'load.sql');
  const lines = [
    `\\set ON_ERROR_STOP on`,
    `set session_replication_role = replica;`,
    `truncate ${[...tables, 'storage.objects', 'storage.buckets'].map(qualified).join(', ')};`,
    `\\i ${sqlPath(join(o.exportDir, 'data-app.sql'))}`,
    // data-app.sql이 search_path를 비운다
    `\\copy "auth"."users" (${AUTH_USER_COLUMNS.map(q).join(', ')}) from ${sqlPath(join(o.exportDir, 'auth-users.csv'))} csv header`,
    `\\copy "storage"."buckets" (${BUCKET_COLUMNS.map(q).join(', ')}) from ${sqlPath(join(o.exportDir, 'storage-buckets.csv'))} csv header`,
    `\\copy "storage"."objects" (${OBJECT_COLUMNS.map(q).join(', ')}) from ${sqlPath(join(o.exportDir, 'storage-objects.csv'))} csv header`,
    `set session_replication_role = origin;`,
  ];
  writeFileSync(script, lines.join('\n') + '\n');
  try {
    const { args, env } = pgArgs(dbUrl);
    await run(tool(o.pgBin, 'psql'), ['-X', '-q', '--no-password', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-f', script, ...args], env);
  } finally {
    rmSync(script, { force: true });
  }
  for (const f of info.files) {
    const src = storagePath(join(o.exportDir, 'files'), f.bucket, f.name);
    const dest = storagePath(o.storageDir, f.bucket, f.name);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
  }
  return withDb(dbUrl, (c) => checkTarget(c, info, o.storageDir));
}

// ── 3. 이전 묶음 ──────────────────────────────────────
export interface BundleManifest {
  kind: typeof BUNDLE_KIND;
  version: 1;
  created_at: string;
  source_host: string;
  counts: Record<string, number>;
  migrations: string[];
  change_log_max: number | null;
  dump: { sha256: string; size: number };
  files: FileEntry[];
  schema: string[];
}

const blobRel = (sha: string) => join('files', sha.slice(0, 2), `${sha}.age`);

export interface BundleOptions extends LoadOptions { recipient: string; out: string; now?: Date }

/** 점검을 통과한 시험 DB를 떠서 오너 공개 키로 암호화한 묶음을 만든다 */
export async function makeBundle(o: BundleOptions): Promise<{ out: string; files: number; dump_bytes: number }> {
  const info = readExport(o.exportDir);
  const recipient = age.parseRecipient(o.recipient);
  if (existsSync(o.out)) throw new Error('묶음 폴더가 이미 있습니다.');
  const dbUrl = urlWith(o.adminUrl, { db: o.dbName });
  const check = await withDb(dbUrl, (c) => checkTarget(c, info, o.storageDir));
  if (!check.ok) throw new Error(`시험 DB 점검을 통과하지 못해 묶음을 만들지 않습니다: ${check.problems[0]}`);
  mkdirSync(join(o.out, 'files'), { recursive: true });
  const work = join(o.out, '.work');
  mkdirSync(work);
  try {
    const dumpFile = join(work, 'folio.dump');
    await dumpDb(o.pgBin, dbUrl, dumpFile);
    const dump = readFileSync(dumpFile);
    const enc = (src: string, dest: string) => age.encryptFile(src, dest, [{ kind: 'x25519', publicKey: recipient }]);
    enc(dumpFile, join(o.out, 'folio.dump.age'));
    for (const f of info.files) {
      const dest = join(o.out, blobRel(f.sha256));
      if (existsSync(dest)) continue;
      mkdirSync(dirname(dest), { recursive: true });
      enc(storagePath(o.storageDir, f.bucket, f.name), dest);
    }
    const manifest: BundleManifest = {
      kind: BUNDLE_KIND, version: 1, created_at: (o.now ?? new Date()).toISOString(), source_host: info.source_host,
      counts: info.counts, migrations: info.migrations, change_log_max: info.change_log_max,
      dump: { sha256: sha256(dump), size: dump.length }, files: info.files, schema: info.schema,
    };
    writeFileSync(join(o.out, 'manifest.json.age'), age.encrypt(Buffer.from(JSON.stringify(manifest), 'utf8'), [{ kind: 'x25519', publicKey: recipient }]));
    return { out: o.out, files: info.files.length, dump_bytes: dump.length };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ── 4. 서버 PC에서 가져오기 ──────────────────────────
export interface ImportOptions {
  bundle: string;
  priv: Buffer;
  adminUrl: string;
  pgBin: string;
  bootstrapSql: string;
  dbName: string;
  storageDir: string;
  /** 풀어 둘 작업 폴더(끝나면 지운다) */
  work: string;
  now?: Date;
}

function decryptChecked(src: string, dest: string, priv: Buffer, want: { sha256: string; size: number }): void {
  const h = createHash('sha256');
  let size = 0;
  age.decryptFile(src, dest, { kind: 'x25519', priv }, (chunk) => { h.update(chunk); size += chunk.length; });
  if (size !== want.size || h.digest('hex') !== want.sha256) {
    rmSync(dest, { force: true });
    throw new Error(`묶음 안 파일의 해시가 맞지 않습니다: ${src}`);
  }
}

export function readBundleManifest(bundle: string, priv: Buffer): BundleManifest {
  const p = join(bundle, 'manifest.json.age');
  if (!existsSync(p)) throw new Error('이전 묶음 폴더가 아닙니다(manifest.json.age 없음).');
  let m: BundleManifest;
  try {
    m = JSON.parse(age.decrypt(readFileSync(p), { kind: 'x25519', priv }).toString('utf8')) as BundleManifest;
  } catch {
    throw new Error('묶음을 열 수 없습니다. 이 서버의 복구 키로 만든 묶음인지 확인하세요.');
  }
  if (m?.kind !== BUNDLE_KIND || m.version !== 1) throw new Error('이전 묶음 형식이 아닙니다.');
  return m;
}

/**
 * 빈 Folio DB에만 넣는다. FolioServer·PostgREST는 멈춘 상태여야 한다(설치 스크립트가 멈추고 다시 켠다).
 * 순서: 묶음 열기 → 비어 있는지 확인 → 덤프 풀기·해시 → 되살리기(restoreDb: 새 DB에 부트스트랩 → pg_restore → 바꿔 넣기)
 *       → 첨부 풀기·해시 → 점검. 마이그레이션은 설치 스크립트가 이어서 한다.
 */
export async function importBundle(o: ImportOptions): Promise<CheckResult & { previous: string | null; source_host: string }> {
  const m = readBundleManifest(o.bundle, o.priv);
  const exists = await withDb(urlWith(o.adminUrl, { db: 'postgres' }), (c) => databaseExists(c, o.dbName));
  if (exists) await assertEmptyTarget(urlWith(o.adminUrl, { db: o.dbName }));
  const files = m.files.filter((f) => BUCKET_RE.test(f.bucket) && checkObjectName(f.name) !== null);
  if (files.length !== m.files.length) throw new Error('묶음에 앱 모양이 아닌 첨부 경로가 있습니다.');
  assertEmptyStorage(o.storageDir, files);
  if (existsSync(o.work)) rmSync(o.work, { recursive: true, force: true });
  mkdirSync(o.work, { recursive: true });
  try {
    const dumpFile = join(o.work, 'folio.dump');
    decryptChecked(join(o.bundle, 'folio.dump.age'), dumpFile, o.priv, m.dump);
    // 첨부를 먼저 작업 폴더에 풀어 해시를 맞춘다(DB를 바꾸기 전에 묶음이 온전한지 본다)
    for (const f of files) {
      const dest = storagePath(join(o.work, 'files'), f.bucket, f.name);
      mkdirSync(dirname(dest), { recursive: true });
      decryptChecked(join(o.bundle, blobRel(f.sha256)), dest, o.priv, f);
    }
    const r = await restoreDb({ pgBin: o.pgBin, adminUrl: o.adminUrl, dump: dumpFile, bootstrapSql: o.bootstrapSql, dbName: o.dbName, now: o.now });
    for (const f of files) {
      const dest = storagePath(o.storageDir, f.bucket, f.name);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(storagePath(join(o.work, 'files'), f.bucket, f.name), dest);
    }
    const check = await withDb(urlWith(o.adminUrl, { db: o.dbName }), (c) => checkTarget(c, m, o.storageDir));
    return { ...check, previous: r.previous, source_host: m.source_host };
  } finally {
    rmSync(o.work, { recursive: true, force: true });
  }
}

/** 넣은 뒤 다시 점검만(행 수·마이그레이션·첨부 해시·구조·권한) */
export async function checkExport(o: LoadOptions): Promise<CheckResult> {
  const info = readExport(o.exportDir);
  return withDb(urlWith(o.adminUrl, { db: o.dbName }), (c) => checkTarget(c, info, o.storageDir));
}

/** 폴더 안 파일 수(보고용) */
export function countFiles(dir: string): number {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) n += countFiles(p);
    else if (statSync(p).isFile()) n++;
  }
  return n;
}
