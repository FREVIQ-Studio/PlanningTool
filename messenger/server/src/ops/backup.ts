// 백업 서비스와 복구 (설계 12.5, 12.6; 설치 계약 messenger/installer/README.md "서버 실행 파일과의 계약").
//
// 클라우드 폴더(<cloud_dir>\FolioMessenger\):
//   recovery-key.age            오너 암호(scrypt)로 잠근 age 개인 키. 설치 7단계 backup-keygen이 만든다
//   db\<stamp>.db.age           DB 스냅샷
//   extra\<stamp>.json.age      설정 파일과 Caddy 사설 CA(pki\authorities\local\)
//   files\ab\<sha256>.age       첨부(내용이 같으면 한 번만)
//   manifest\<stamp>.json.age   위 파일들의 경로·크기·암호화 전 sha256. 마지막에 쓴다(있으면 그 백업은 완전하다)
//   README.txt
// stamp는 현지 날짜(yyyy-MM-dd). 같은 날 두 번째부터 yyyy-MM-dd.HHmmss. 한 번 쓴 파일은 덮어쓰지 않는다.
// 서버 PC는 공개 키만 가지므로 백업을 만들 수만 있고 풀 수 없다. 풀기(verify·restore)는 오너 암호가 필요하다.
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ResolvedConfig } from '../config';
import { Db } from '../db/db';
import { MIGRATIONS } from '../db/migrations';
import type { Logger } from '../util/logger';
import { SERVER_VERSION } from '../version';
import * as age from './age';
import { integrity, prepareRestore, snapshot } from './maintenance';
import { storagePath } from '../services/files';
import { backupFolio, restoreFolio, verifyFolio, type Crypto, type FolioManifest } from './folio-backup';

export class BackupError extends Error {
  constructor(message: string, readonly exitCode = 1) {
    super(message);
  }
}

const RECOVERY_LOGN = 18;
const LOCK_STALE_MS = 6 * 3600_000;
const SNAPSHOT_FRESH_MS = 2 * 3600_000;
const MANIFEST_FORMAT = 1;

export interface Manifest {
  format: number;
  stamp: string;
  created_at: string;
  server_version: string;
  schema: number;
  epoch: string;
  snapshot_created_at: string;
  db: { path: string; size: number; sha256: string };
  extra: { path: string; size: number; sha256: string };
  files: { sha256: string; size: number }[];
  missing_files: string[];
  /** Folio 서버를 함께 담았을 때(설정에 folio가 있을 때)만 */
  folio?: FolioManifest;
}

interface Extra {
  config: string | null;
  caddy_pki: Record<string, string>;
}

// ── 키 ──

/** 설치 7단계: 키 쌍을 만들고 개인 키를 암호로 잠가 recovery-key.age로 쓴다. 있으면 덮어쓰지 않는다 */
export function keygen(recoveryOut: string, passphrase: string, logN = RECOVERY_LOGN): { public_key: string } {
  checkPassphrase(passphrase);
  if (existsSync(recoveryOut)) throw new BackupError('복구 키 파일이 이미 있습니다. 덮어쓰지 않습니다.');
  const id = age.generateIdentity();
  mkdirSync(dirname(recoveryOut), { recursive: true });
  const sealed = age.encrypt(Buffer.from(age.keyFileText(id), 'utf8'), [{ kind: 'scrypt', passphrase, logN }]);
  writeFileSync(`${recoveryOut}.partial`, sealed, { flag: 'wx' });
  renameSync(`${recoveryOut}.partial`, recoveryOut);
  return { public_key: id.recipient };
}

/** recovery-key.age를 암호로 풀어 개인 키를 얻는다. 암호가 틀리면 종료 코드 3 */
export function openRecovery(recoveryPath: string, passphrase: string): { priv: Buffer; recipient: string } {
  if (!existsSync(recoveryPath)) throw new BackupError('복구 키 파일(recovery-key.age)이 없습니다.');
  try {
    return age.identityFromKeyFile(age.decrypt(readFileSync(recoveryPath), { kind: 'scrypt', passphrase }).toString('utf8'));
  } catch (e) {
    if (e instanceof age.AgeError && e.code === 'bad_passphrase') throw new BackupError('백업 암호가 맞지 않습니다.', 3);
    throw e;
  }
}

export function keyInfo(recoveryPath: string, passphrase: string): { public_key: string } {
  return { public_key: openRecovery(recoveryPath, passphrase).recipient };
}

function checkPassphrase(p: string): void {
  if ([...p].length < 8) throw new BackupError('백업 암호는 8자 이상이어야 합니다.');
}

// ── 경로 ──

function cloudRoot(cfg: ResolvedConfig): string {
  if (!cfg.paths.cloudRoot) throw new BackupError('설정에 cloud_dir가 없습니다.');
  return cfg.paths.cloudRoot;
}
export function recoveryPath(cfg: ResolvedConfig): string {
  return join(cloudRoot(cfg), 'recovery-key.age');
}
const fileBlobPath = (root: string, sha: string) => join(root, 'files', sha.slice(0, 2), `${sha}.age`);

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
export function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function localTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// yyyy-MM-dd, 같은 날 둘째부터 yyyy-MM-dd.HHmmss, 같은 초면 yyyy-MM-dd.HHmmss-2…
const STAMP_RE = /^(\d{4}-\d{2}-\d{2})(?:\.(\d{6})(?:-(\d{1,4}))?)?\.json\.age$/;
function stampKey(name: string): string {
  const m = STAMP_RE.exec(`${name}.json.age`)!;
  // 날짜만인 stamp는 그날의 첫 백업이다. 시각 자리를 비우면 '|'(0x7C)가 숫자보다 커서 그날 마지막으로 정렬돼
  // latest·날짜 복구가 그날 첫 백업을 고르고 보관 규칙도 어긋났다(실제 설치 시험에서 발견). 시각을 000000 앞에 둔다.
  return `${m[1]}|${m[2] === undefined ? '      ' : m[2]}|${(m[3] ?? '0').padStart(4, '0')}`;
}

/** 완전한 백업(manifest가 있는 것)의 stamp, 오래된 것부터 */
function stamps(root: string): string[] {
  const dir = join(root, 'manifest');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => STAMP_RE.test(n))
    .map((n) => n.slice(0, -'.json.age'.length))
    .sort((a, b) => (stampKey(a) < stampKey(b) ? -1 : stampKey(a) > stampKey(b) ? 1 : 0));
}

export function listBackups(cfg: ResolvedConfig): { dates: string[]; stamps: string[] } {
  const all = stamps(cloudRoot(cfg));
  return { dates: [...new Set(all.map((s) => s.slice(0, 10)))].sort().reverse(), stamps: all.reverse() };
}

// ── 쓰기 도우미 ──

function sha256File(p: string): { sha256: string; size: number } {
  const b = readFileSync(p);
  return { sha256: createHash('sha256').update(b).digest('hex'), size: b.length };
}

function writeAtomic(p: string, data: string | Buffer): void {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, p);
}

/** 한 번 쓴 파일은 덮어쓰지 않는다 */
function encryptNew(src: string, dest: string, recipient: Buffer): void {
  if (existsSync(dest)) throw new BackupError(`이미 있는 백업 파일을 덮어쓰려 했습니다: ${relative(dirname(dirname(dest)), dest)}`);
  mkdirSync(dirname(dest), { recursive: true });
  age.encryptFile(src, dest, [{ kind: 'x25519', publicKey: recipient }]);
}

/** Folio 백업 부분에 넘기는 암호화 도구(같은 키, 같은 첨부 저장소) */
function cryptoFor(root: string, recipient: Buffer | null, priv: Buffer | null): Crypto {
  return {
    encryptNew: (src, dest) => encryptNew(src, dest, recipient!),
    encryptBytesNew: (data, dest) => encryptBytesNew(data, dest, recipient!),
    decryptChecked: (src, dest, want) => decryptChecked(src, dest, priv!, want),
    blobPath: (sha) => fileBlobPath(root, sha),
  };
}

function encryptBytesNew(data: Buffer, dest: string, recipient: Buffer): void {
  if (existsSync(dest)) throw new BackupError('이미 있는 백업 파일을 덮어쓰려 했습니다.');
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(`${dest}.partial`, age.encrypt(data, [{ kind: 'x25519', publicKey: recipient }]));
  renameSync(`${dest}.partial`, dest);
}

// ── 잠금 ──

function acquireLock(cfg: ResolvedConfig, now: number): () => void {
  const p = cfg.paths.backupLock;
  mkdirSync(dirname(p), { recursive: true });
  try {
    writeFileSync(p, JSON.stringify({ pid: process.pid, at: new Date(now).toISOString() }), { flag: 'wx' });
  } catch {
    const age = Date.now() - statSync(p).mtimeMs;
    if (age < LOCK_STALE_MS) throw new BackupError('다른 백업이 진행 중입니다.');
    writeFileSync(p, JSON.stringify({ pid: process.pid, at: new Date(now).toISOString() }));
  }
  return () => rmSync(p, { force: true });
}

// ── 스냅샷 고르기 ──

function latestLocalSnapshot(cfg: ResolvedConfig): { db: string; createdAt: number } | null {
  const root = cfg.paths.backupsLocal;
  if (!existsSync(root)) return null;
  const dirs = readdirSync(root)
    .filter((n) => !n.startsWith('.') && existsSync(join(root, n, 'snapshot.json')) && existsSync(join(root, n, 'messenger.db')))
    .sort();
  const last = dirs[dirs.length - 1];
  if (!last) return null;
  const info = JSON.parse(readFileSync(join(root, last, 'snapshot.json'), 'utf8')) as { created_at: string };
  return { db: join(root, last, 'messenger.db'), createdAt: Date.parse(info.created_at) };
}

// ── 매일 백업 ──

export interface BackupResult {
  ok: boolean;
  stamp: string;
  db_snapshot: string;
  files_added: number;
  files_total: number;
  missing_files: number;
  deleted_old: number;
  /** 백업에 담은 Caddy 사설 CA 파일 수(pki\authorities\local) */
  caddy_files: number;
  /** 사설 CA를 읽지 못했을 때 그 까닭. 백업은 그래도 만든다(DB·첨부가 더 중요하다) */
  caddy_warning?: string;
  /** 이번에 새로 담은 Folio 첨부 수(Folio가 없으면 없음) */
  folio_files_added?: number;
}

export interface LastBackup {
  request_id?: string;
  ok: boolean;
  finished_at: string;
  last_success_at: string | null;
  db_snapshot?: string;
  files_added?: number;
  caddy_files?: number;
  caddy_warning?: string;
  error?: string;
}

export function readLastBackup(cfg: ResolvedConfig): LastBackup | null {
  try {
    return JSON.parse(readFileSync(cfg.paths.lastBackup, 'utf8')) as LastBackup;
  } catch {
    return null;
  }
}

/**
 * 설계 12.5 "매일 백업 순서": 잠금 → 최신 스냅샷 무결성 검사 → 스냅샷이 가리키는 첨부 중 없는 것만 암호화 →
 * DB·설정·사설 CA 암호화 → manifest → last_backup.json → 잠금 해제. 결과는 성공·실패 모두 last_backup.json에 남긴다.
 */
export async function runBackup(
  cfg: ResolvedConfig,
  /** freshSnapshot: 지금 DB에서 스냅샷을 새로 뜬다("지금 백업" 요청). 아니면 2시간 안의 로컬 스냅샷을 쓴다(매일 백업) */
  opts: { configPath?: string; requestId?: string; now?: number; log?: Logger; freshSnapshot?: boolean } = {},
): Promise<BackupResult> {
  const now = opts.now ?? Date.now();
  const prev = readLastBackup(cfg);
  try {
    const result = await backupOnce(cfg, now, opts.configPath, !!opts.freshSnapshot);
    writeAtomic(cfg.paths.lastBackup, JSON.stringify({
      ...(opts.requestId ? { request_id: opts.requestId } : {}),
      ok: true, finished_at: new Date().toISOString(), last_success_at: new Date().toISOString(),
      db_snapshot: result.db_snapshot, files_added: result.files_added, caddy_files: result.caddy_files,
      ...(result.caddy_warning ? { caddy_warning: result.caddy_warning } : {}),
    } satisfies LastBackup));
    opts.log?.info('backup.ok', { stamp: result.stamp, files_added: result.files_added, missing: result.missing_files, caddy_files: result.caddy_files });
    if (result.caddy_warning) opts.log?.warn('backup.caddy_pki', { err: result.caddy_warning });
    return result;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    writeAtomic(cfg.paths.lastBackup, JSON.stringify({
      ...(opts.requestId ? { request_id: opts.requestId } : {}),
      ok: false, finished_at: new Date().toISOString(), last_success_at: prev?.last_success_at ?? (prev?.ok ? prev.finished_at : null), error,
    } satisfies LastBackup));
    opts.log?.error('backup.failed', { err: error });
    throw e;
  }
}

async function backupOnce(cfg: ResolvedConfig, now: number, configPath?: string, freshSnapshot = false): Promise<BackupResult> {
  const root = cloudRoot(cfg);
  if (!cfg.backup.public_key) throw new BackupError('설정에 backup.public_key가 없습니다.');
  const recipient = age.parseRecipient(cfg.backup.public_key);
  // 설치가 만든 <cloud_dir>\FolioMessenger를 본다. 백업 서비스 계정은 이 폴더에만 권한이 있어 그 위(예: 사용자 프로필 안의
  // Google Drive 미러링 폴더)는 존재 확인조차 할 수 없다. 이 폴더가 없으면 동기화 폴더가 빠진 것으로 보고 새로 만들지 않는다.
  if (!existsSync(root)) throw new BackupError('클라우드 백업 폴더가 없습니다. 동기화 프로그램과 폴더 위치를 확인하세요(설치를 다시 실행하면 만듭니다).');
  const release = acquireLock(cfg, now);
  let work: string | null = null;
  try {
    // 1·2. 최신 로컬 스냅샷. 없거나 오래됐으면 지금 DB에서 하나 뜬다(임시 폴더)
    // "지금 백업"은 지금 상태를 담아야 한다. 최대 2시간 전 스냅샷을 쓰면 그 뒤의 글·첨부가 빠졌다(실제 설치 시험에서 발견)
    let snap = freshSnapshot ? null : latestLocalSnapshot(cfg);
    if (!snap || now - snap.createdAt > SNAPSHOT_FRESH_MS) {
      if (!existsSync(cfg.paths.db)) throw new BackupError('DB 파일이 없습니다.');
      // 시스템 임시 폴더가 아니라 <data>\backups\staging(설치가 만들고 백업 계정만 쓴다)에 뜬다. 가상 서비스 계정의 첫 실행에는
      // 프로필이 없어 os.tmpdir()이 C:\Users\Default\…\Temp를 가리키고 쓰기가 거부된다(실제 설치 시험에서 발견)
      mkdirSync(cfg.paths.backupStaging, { recursive: true });
      work = mkdtempSync(join(cfg.paths.backupStaging, 'fm-backup-'));
      const live = new Db(cfg.paths.db);
      try {
        const info = await snapshot(live, work, now);
        snap = { db: info.db, createdAt: Date.parse(info.created_at) };
      } finally {
        live.raw.close();
      }
    }
    const check = integrity(snap.db);
    if (!check.ok) throw new BackupError(`스냅샷 무결성 검사 실패: ${check.integrity} / ${check.fts} / fk ${check.foreign_keys}`);

    const d = new DatabaseSync(snap.db, { readOnly: true });
    let files: { sha256: string; size: number }[];
    let epoch: string;
    let schema: number;
    try {
      files = d.prepare("select sha256, max(size) as size from files where status = 'ready' group by sha256 order by sha256").all() as never;
      epoch = (d.prepare('select instance_epoch from workspace where id = 1').get() as { instance_epoch: string }).instance_epoch;
      schema = (d.prepare('select max(version) as v from schema_migrations').get() as { v: number }).v;
    } finally {
      d.close();
    }

    // 3. 첨부: 클라우드에 없는 것만
    let added = 0;
    const missing: string[] = [];
    for (const f of files) {
      const dest = fileBlobPath(root, f.sha256);
      if (existsSync(dest)) continue;
      const src = storagePath(cfg.paths.files, f.sha256);
      if (!existsSync(src)) {
        missing.push(f.sha256);
        continue;
      }
      encryptNew(src, dest, recipient);
      added++;
    }

    // 4. DB·설정·사설 CA, manifest
    const day = localDate(now);
    const taken = (st: string) => existsSync(join(root, 'manifest', `${st}.json.age`)) || existsSync(join(root, 'db', `${st}.db.age`));
    let stamp = day;
    if (taken(stamp)) stamp = `${day}.${localTime(now)}`;
    for (let n = 2; taken(stamp); n++) stamp = `${day}.${localTime(now)}-${n}`;
    const dbRel = `db/${stamp}.db.age`;
    const extraRel = `extra/${stamp}.json.age`;
    const dbHash = sha256File(snap.db);
    encryptNew(snap.db, join(root, ...dbRel.split('/')), recipient);
    const ex = collectExtra(cfg, configPath);
    const extra = Buffer.from(JSON.stringify(ex.extra), 'utf8');
    encryptBytesNew(extra, join(root, ...extraRel.split('/')), recipient);
    let folio: { manifest: FolioManifest; files_added: number } | null = null;
    if (cfg.folio) {
      mkdirSync(cfg.paths.backupStaging, { recursive: true });
      const fw = mkdtempSync(join(cfg.paths.backupStaging, 'fm-folio-'));
      try {
        folio = await backupFolio(cfg.folio, root, fw, stamp, cryptoFor(root, recipient, null));
      } finally {
        rmSync(fw, { recursive: true, force: true });
      }
    }
    const manifest: Manifest = {
      format: MANIFEST_FORMAT, stamp, created_at: new Date(now).toISOString(), server_version: SERVER_VERSION, schema, epoch,
      snapshot_created_at: new Date(snap.createdAt).toISOString(),
      db: { path: dbRel, ...dbHash },
      extra: { path: extraRel, size: extra.length, sha256: createHash('sha256').update(extra).digest('hex') },
      files, missing_files: missing,
      ...(folio ? { folio: folio.manifest } : {}),
    };
    encryptBytesNew(Buffer.from(JSON.stringify(manifest), 'utf8'), join(root, 'manifest', `${stamp}.json.age`), recipient);
    writeReadme(root);
    const deleted = applyRetention(root, cfg.backup.keep_daily, cfg.backup.keep_monthly);
    return {
      ok: true, stamp, db_snapshot: dbRel, files_added: added, files_total: files.length, missing_files: missing.length, deleted_old: deleted,
      caddy_files: Object.keys(ex.extra.caddy_pki).length, ...(ex.caddyWarning ? { caddy_warning: ex.caddyWarning } : {}),
      ...(folio ? { folio_files_added: folio.files_added } : {}),
    };
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
    release();
  }
}

/** <caddy-data>\pki\authorities\local: Caddy 내부 CA(루트·중간 인증서와 키). 설치가 이 폴더만 백업 계정에 읽기로 연다(설계 12.5) */
export function caddyPkiDir(caddyData: string): string {
  return join(caddyData, 'pki', 'authorities', 'local');
}

function collectExtra(cfg: ResolvedConfig, configPath?: string): { extra: Extra; caddyWarning?: string } {
  const out: Extra = { config: null, caddy_pki: {} };
  if (configPath && existsSync(configPath)) out.config = readFileSync(configPath, 'utf8');
  if (!cfg.paths.caddyData) return { extra: out };
  const pki = caddyPkiDir(cfg.paths.caddyData);
  try {
    statSync(pki);
  } catch (e) {
    // 폴더가 없으면(공인 인증서 모드 등) 담을 CA가 없다. 권한 오류는 숨기지 않는다: 예전에는 existsSync가 거짓으로 삼켜
    // 백업에 CA가 빠진 채(caddy_files 0) 성공으로 보였다(실제 설치 시험에서 발견)
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { extra: out };
    return { extra: out, caddyWarning: `사설 CA 폴더를 읽지 못했습니다(${code ?? 'error'}): ${pki}` };
  }
  try {
    for (const n of readdirSync(pki)) {
      const p = join(pki, n);
      if (statSync(p).isFile()) out.caddy_pki[n] = readFileSync(p).toString('base64');
    }
  } catch (e) {
    out.caddy_pki = {};
    return { extra: out, caddyWarning: `사설 CA 파일을 읽지 못했습니다(${(e as NodeJS.ErrnoException).code ?? 'error'}): ${pki}` };
  }
  return { extra: out };
}

const README = `이 폴더는 Folio 메신저 서버의 암호화된 백업입니다. 지우거나 고치지 마세요.

- recovery-key.age   백업을 푸는 개인 키. 오너의 백업 암호로 잠겨 있습니다.
- db\\, extra\\, files\\, manifest\\   age 형식으로 암호화한 DB 스냅샷, 설정·사설 CA, 첨부, 목록.

복구: 서버 PC에서 messenger.bat restore (운영 가이드의 "복구"). 백업 암호가 필요합니다.
암호를 잃으면 이 백업은 풀 수 없습니다.
`;

function writeReadme(root: string): void {
  const p = join(root, 'README.txt');
  if (!existsSync(p)) writeFileSync(p, README.replace(/\n/g, '\r\n'), 'utf8');
}

/** DB 스냅샷: 최근 keepDaily개 + 달마다 마지막 것 keepMonthly개. 첨부는 지우지 않는다 */
export function applyRetention(root: string, keepDaily: number, keepMonthly: number): number {
  const all = stamps(root);
  const keep = new Set(all.slice(-keepDaily));
  const byMonth = new Map<string, string>();
  for (const s of all) byMonth.set(s.slice(0, 7), s);
  [...byMonth.values()].slice(-keepMonthly).forEach((s) => keep.add(s));
  let deleted = 0;
  for (const s of all) {
    if (keep.has(s)) continue;
    // manifest를 먼저 지워 반쯤 지운 백업이 완전한 것으로 보이지 않게 한다
    for (const p of [join(root, 'manifest', `${s}.json.age`), join(root, 'db', `${s}.db.age`), join(root, 'extra', `${s}.json.age`)]) {
      try {
        unlinkSync(p);
      } catch {
        /* 없음 */
      }
    }
    deleted++;
  }
  return deleted;
}

// ── 풀기 ──

function pickStamp(root: string, date: string | 'latest'): string {
  const all = stamps(root);
  const cands = date === 'latest' ? all : all.filter((s) => s.slice(0, 10) === date);
  const s = cands[cands.length - 1];
  if (!s) throw new BackupError(date === 'latest' ? '백업이 없습니다.' : `${date} 백업이 없습니다.`);
  return s;
}

function readManifest(root: string, stamp: string, priv: Buffer): Manifest {
  const m = JSON.parse(age.decrypt(readFileSync(join(root, 'manifest', `${stamp}.json.age`)), { kind: 'x25519', priv }).toString('utf8')) as Manifest;
  if (m.format !== MANIFEST_FORMAT) throw new BackupError(`모르는 manifest 형식(${m.format})입니다. 더 새 서버로 복구하세요.`);
  return m;
}

function decryptChecked(src: string, dest: string, priv: Buffer, want: { sha256: string; size: number }): void {
  const h = createHash('sha256');
  const size = age.decryptFile(src, dest, { kind: 'x25519', priv }, (c) => h.update(c));
  const got = h.digest('hex');
  if (got !== want.sha256 || size !== want.size) {
    rmSync(dest, { force: true });
    throw new BackupError(`해시가 맞지 않습니다: ${relative(dirname(dirname(src)), src)}`);
  }
}

/** 설치 검증 7번: 최신 백업을 임시 폴더에 풀어 manifest의 해시와 대조한다(첨부 포함) */
export function verifyBackup(cfg: ResolvedConfig, passphrase: string, which: string | 'latest' = 'latest'): { checked: number; stamp: string } {
  const root = cloudRoot(cfg);
  const { priv } = openRecovery(recoveryPath(cfg), passphrase);
  const stamp = pickStamp(root, which);
  const m = readManifest(root, stamp, priv);
  const work = mkdtempSync(join(tmpdir(), 'fm-verify-'));
  let checked = 0;
  try {
    decryptChecked(join(root, ...m.db.path.split('/')), join(work, 'db'), priv, m.db);
    checked++;
    const r = integrity(join(work, 'db'));
    if (!r.ok) throw new BackupError(`백업 DB 무결성 검사 실패: ${r.integrity} / ${r.fts}`);
    decryptChecked(join(root, ...m.extra.path.split('/')), join(work, 'extra'), priv, m.extra);
    checked++;
    for (const f of m.files) {
      if (m.missing_files.includes(f.sha256)) continue;
      const src = fileBlobPath(root, f.sha256);
      if (!existsSync(src)) throw new BackupError(`첨부 백업이 없습니다: ${f.sha256.slice(0, 12)}…`);
      decryptChecked(src, join(work, 'f'), priv, f);
      rmSync(join(work, 'f'), { force: true });
      checked++;
    }
    if (m.folio) checked += verifyFolio(m.folio, root, work, cryptoFor(root, null, priv));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { checked, stamp };
}

/**
 * 복구(설계 12.6 5~7단계): target(빈 폴더)에 데이터 폴더 구조로 풀고 해시 대조, 무결성 검사, 세션·티켓 비우기,
 * instance_epoch 새로. 사설 CA는 <caddy-data>\pki\authorities\local\에 둔다. 서비스는 멈춘 상태여야 한다.
 */
export function restore(
  cfg: ResolvedConfig,
  opts: { date: string; target: string; caddyData: string | null; passphrase: string },
): { files: number; stamp: string; epoch: string; missing_files: number; caddy_files: number; folio?: { files: number; config_files: number } } {
  const root = cloudRoot(cfg);
  if (existsSync(opts.target) && readdirSync(opts.target).length) throw new BackupError('복구 대상 폴더가 비어 있지 않습니다.');
  const { priv } = openRecovery(recoveryPath(cfg), opts.passphrase);
  const stamp = pickStamp(root, opts.date);
  const m = readManifest(root, stamp, priv);
  const t = opts.target;
  for (const d of ['db', 'files', 'tmp', join('backups', 'local'), 'run']) mkdirSync(join(t, d), { recursive: true });
  const dbPath = join(t, 'db', 'messenger.db');
  decryptChecked(join(root, ...m.db.path.split('/')), dbPath, priv, m.db);
  const r = integrity(dbPath);
  if (!r.ok) throw new BackupError(`복구한 DB 무결성 검사 실패: ${r.integrity} / ${r.fts}`);
  let files = 0;
  for (const f of m.files) {
    if (m.missing_files.includes(f.sha256)) continue;
    const dest = storagePath(join(t, 'files'), f.sha256);
    mkdirSync(dirname(dest), { recursive: true });
    decryptChecked(fileBlobPath(root, f.sha256), dest, priv, f);
    files++;
  }
  // 설정·사설 CA
  const extraTmp = join(t, 'tmp', `extra-${randomUUID()}`);
  decryptChecked(join(root, ...m.extra.path.split('/')), extraTmp, priv, m.extra);
  const extra = JSON.parse(readFileSync(extraTmp, 'utf8')) as Extra;
  rmSync(extraTmp, { force: true });
  let caddyFiles = 0;
  if (opts.caddyData && Object.keys(extra.caddy_pki).length) {
    const pki = caddyPkiDir(opts.caddyData);
    mkdirSync(pki, { recursive: true });
    for (const [name, b64] of Object.entries(extra.caddy_pki)) {
      if (name.includes('/') || name.includes('\\') || name.includes(sep) || name.startsWith('.')) continue;
      writeFileSync(join(pki, name), Buffer.from(b64, 'base64'));
      caddyFiles++;
    }
    // 지금 Caddy가 가진 서버 인증서(72시간짜리)는 지금 CA가 낸 것이다. 복구한 CA와 다르면 팀원 앱(복구한 루트를 고정)이
    // 붙지 못하므로 지운다. Caddy가 다음 시작 때 복구한 CA로 새로 낸다.
    if (caddyFiles) rmSync(join(opts.caddyData, 'certificates', 'local'), { recursive: true, force: true });
  }
  if (extra.config) writeFileSync(join(t, 'backups', `config-${stamp}.json`), extra.config);
  const prep = prepareRestore(dbPath);
  // Folio: 덤프·첨부·설정을 <target>\folio\ 아래에 푼다. DB 되살리기는 folio-restore-db가 한다
  const folio = m.folio ? restoreFolio(m.folio, root, t, cryptoFor(root, null, priv)) : undefined;
  return { files, stamp, epoch: prep.epoch, missing_files: m.missing_files.length, caddy_files: caddyFiles, ...(folio ? { folio } : {}) };
}

// ── 되돌리기 정보 ──

/** 업데이트 직전 DB 사본과 지금 DB를 견준다: 되돌리면 잃을 메시지 수, 스키마가 바뀌었는지 */
export function rollbackInfo(cfg: ResolvedConfig, snapshotPath: string): { messages_since: number; schema_changed: boolean; schema_now: number; schema_snapshot: number } {
  if (!existsSync(snapshotPath)) throw new BackupError('DB 사본이 없습니다.');
  if (!existsSync(cfg.paths.db)) throw new BackupError('지금 DB가 없습니다.');
  const read = (p: string) => {
    const d = new DatabaseSync(p, { readOnly: true });
    try {
      const v = (d.prepare("select max(version) as v from schema_migrations").get() as { v: number | null }).v ?? 0;
      const maxId = (d.prepare('select coalesce(max(id), 0) as m from messages').get() as { m: number }).m;
      return { d, v, maxId };
    } catch (e) {
      d.close();
      throw e;
    }
  };
  const snap = read(snapshotPath);
  snap.d.close();
  const now = read(cfg.paths.db);
  try {
    const since = (now.d.prepare('select count(*) as n from messages where id > ?').get(snap.maxId) as { n: number }).n;
    return { messages_since: since, schema_changed: now.v !== snap.v, schema_now: now.v, schema_snapshot: snap.v };
  } finally {
    now.d.close();
  }
}

export const LATEST_SCHEMA = MIGRATIONS[MIGRATIONS.length - 1]!.version;

// ── 백업 서비스 ──

/** 다음 매일 백업 시각(현지 HH:MM). 오늘 시각이 지났고 오늘 성공한 백업이 없으면 지금 */
export function dailyDue(now: number, dailyAt: string, lastSuccessAt: string | null): boolean {
  const [h, m] = dailyAt.split(':').map(Number) as [number, number];
  const today = new Date(now);
  const at = new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, m).getTime();
  if (now < at) return false;
  if (!lastSuccessAt) return true;
  return Date.parse(lastSuccessAt) < at;
}

/**
 * FolioMessengerBackup 서비스 본체: 5초마다 run-now.json을 보고, 매일 backup.daily_at에 백업한다.
 * once면 요청 하나(run-now가 있으면 그것, 없으면 바로 하나)를 처리하고 끝난다. 실패한 매일 백업은 30분 뒤 다시 한다.
 */
export async function backupService(
  cfg: ResolvedConfig,
  opts: { configPath?: string; once?: boolean; log?: Logger; signal?: AbortSignal; pollMs?: number },
): Promise<void> {
  const pollMs = opts.pollMs ?? 5000;
  let retryAfter = 0;
  const readRunNow = (): { request_id?: string } | null => {
    if (!existsSync(cfg.paths.runNow)) return null;
    let req: { request_id?: string } = {};
    try {
      req = JSON.parse(readFileSync(cfg.paths.runNow, 'utf8').replace(/^﻿/, '')) as { request_id?: string };
    } catch {
      /* 내용이 깨졌어도 요청으로 본다 */
    }
    rmSync(cfg.paths.runNow, { force: true });
    return req;
  };
  for (;;) {
    if (opts.signal?.aborted) return;
    const req = readRunNow();
    const now = Date.now();
    if (req || opts.once) {
      try {
        await runBackup(cfg, { configPath: opts.configPath, requestId: req?.request_id, log: opts.log, freshSnapshot: !!req });
      } catch {
        /* last_backup.json에 남았다 */
      }
      if (opts.once) return;
    } else if (now >= retryAfter && dailyDue(now, cfg.backup.daily_at, readLastBackup(cfg)?.last_success_at ?? null)) {
      try {
        await runBackup(cfg, { configPath: opts.configPath, log: opts.log });
      } catch {
        retryAfter = Date.now() + 30 * 60_000;
      }
    }
    await new Promise<void>((r) => {
      const t = setTimeout(r, pollMs);
      opts.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        r();
      }, { once: true });
    });
  }
}

/** 표준 입력 첫 줄을 암호로 읽는다(명령줄 인자·로그에 남기지 않는다) */
export function readPassphraseStdin(): string {
  const raw = readFileSync(0, 'utf8').replace(/^﻿/, '');
  const line = raw.split(/\r?\n/)[0] ?? '';
  if (!line) throw new BackupError('표준 입력에서 백업 암호를 읽지 못했습니다.');
  return line;
}
