// Folio 서버 백업·복구 부분(docs/design/folio-server-design.md 6.1). 메신저 백업 묶음에 함께 넣는다.
// 클라우드 폴더(<cloud_dir>\FolioMessenger\) 안:
//   folio\<stamp>.dump.age          Folio DB(pg_dump -Fc, 백업 역할)
//   folio\<stamp>.config.json.age   Folio 설정 폴더의 파일(설정, JWT 비밀, PostgREST 설정, 티켓 키)
//   files\ab\<sha256>.age           첨부(메신저 첨부와 같은 저장소: 내용이 같으면 한 번만)
//   manifest\<stamp>.json.age의 folio 항목에 위 경로·해시와 첨부 목록(버킷, 이름, sha256)
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { dumpDb } from '../../../folio/src/ops/dbops';
import { checkObjectName, BUCKET_RE } from '../../../folio/src/storage/paths';

export interface FolioBackupConfig {
  pg_bin: string;
  backup_db_url_file: string;
  storage_dir: string;
  config_dir: string;
}

export interface Blob {
  path: string;
  size: number;
  sha256: string;
}

export interface FolioManifest {
  dump: Blob;
  config: Blob;
  files: { bucket: string; name: string; sha256: string; size: number }[];
  config_files: number;
}

export interface Crypto {
  encryptNew(src: string, dest: string): void;
  encryptBytesNew(data: Buffer, dest: string): void;
  decryptChecked(src: string, dest: string, want: { sha256: string; size: number }): void;
  blobPath(sha256: string): string;
}

const sha256File = (p: string) => {
  const b = readFileSync(p);
  return { sha256: createHash('sha256').update(b).digest('hex'), size: b.length };
};

/** 저장 폴더의 첨부 목록(.tmp, .quarantine 제외) */
function listStorage(dir: string): { bucket: string; name: string; full: string }[] {
  const out: { bucket: string; name: string; full: string }[] = [];
  if (!existsSync(dir)) return out;
  const walk = (base: string, bucket: string, d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(base, bucket, p);
      else if (e.isFile()) out.push({ bucket, name: relative(base, p).split(sep).join('/'), full: p });
    }
  };
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.') || !BUCKET_RE.test(e.name)) continue;
    walk(join(dir, e.name), e.name, join(dir, e.name));
  }
  return out.sort((a, b) => (a.bucket + a.name < b.bucket + b.name ? -1 : 1));
}

export async function backupFolio(
  f: FolioBackupConfig, root: string, work: string, stamp: string, c: Crypto,
): Promise<{ manifest: FolioManifest; files_added: number }> {
  mkdirSync(join(root, 'folio'), { recursive: true });
  // 1. DB
  const url = readFileSync(f.backup_db_url_file, 'utf8').trim();
  const dumpFile = join(work, 'folio.dump');
  await dumpDb(f.pg_bin, url, dumpFile);
  const dumpRel = `folio/${stamp}.dump.age`;
  const dumpHash = sha256File(dumpFile);
  c.encryptNew(dumpFile, join(root, ...dumpRel.split('/')));
  // 2. 첨부: 클라우드에 없는 것만
  let added = 0;
  const files: FolioManifest['files'] = [];
  for (const s of listStorage(f.storage_dir)) {
    if (!checkObjectName(s.name)) continue; // 앱 경로 모양이 아닌 파일은 담지 않는다
    const h = sha256File(s.full);
    files.push({ bucket: s.bucket, name: s.name, ...h });
    const dest = c.blobPath(h.sha256);
    if (existsSync(dest)) continue;
    c.encryptNew(s.full, dest);
    added++;
  }
  // 3. 설정 폴더(작은 파일만)
  const cfgFiles: Record<string, string> = {};
  if (existsSync(f.config_dir)) {
    for (const n of readdirSync(f.config_dir)) {
      const p = join(f.config_dir, n);
      const st = statSync(p);
      if (st.isFile() && st.size <= 256 * 1024) cfgFiles[n] = readFileSync(p).toString('base64');
    }
  }
  const cfgBuf = Buffer.from(JSON.stringify(cfgFiles), 'utf8');
  const cfgRel = `folio/${stamp}.config.json.age`;
  c.encryptBytesNew(cfgBuf, join(root, ...cfgRel.split('/')));
  return {
    files_added: added,
    manifest: {
      dump: { path: dumpRel, ...dumpHash },
      config: { path: cfgRel, size: cfgBuf.length, sha256: createHash('sha256').update(cfgBuf).digest('hex') },
      files,
      config_files: Object.keys(cfgFiles).length,
    },
  };
}

/** 확인만: 덤프·설정·첨부를 풀어 해시를 대조한다 */
export function verifyFolio(m: FolioManifest, root: string, work: string, c: Crypto): number {
  let n = 0;
  c.decryptChecked(join(root, ...m.dump.path.split('/')), join(work, 'folio.dump'), m.dump);
  rmSync(join(work, 'folio.dump'), { force: true });
  n++;
  c.decryptChecked(join(root, ...m.config.path.split('/')), join(work, 'folio.cfg'), m.config);
  rmSync(join(work, 'folio.cfg'), { force: true });
  n++;
  for (const f of m.files) {
    c.decryptChecked(c.blobPath(f.sha256), join(work, 'ff'), f);
    rmSync(join(work, 'ff'), { force: true });
    n++;
  }
  return n;
}

/**
 * 복구: <target>\folio\folio.dump, <target>\folio\storage\<버킷>\<경로>, <target>\folio\config\<파일>.
 * DB 되살리기(pg_restore)와 폴더 바꿔 넣기는 설치 스크립트가 `folio-restore-db`로 한다.
 */
export function restoreFolio(m: FolioManifest, root: string, target: string, c: Crypto): { files: number; config_files: number } {
  const base = join(target, 'folio');
  mkdirSync(join(base, 'storage'), { recursive: true });
  mkdirSync(join(base, 'config'), { recursive: true });
  c.decryptChecked(join(root, ...m.dump.path.split('/')), join(base, 'folio.dump'), m.dump);
  let files = 0;
  for (const f of m.files) {
    // manifest를 믿지 않는다: 버킷·경로가 앱 모양이 아니면 건너뛴다(폴더 밖으로 나가지 않게)
    if (!BUCKET_RE.test(f.bucket) || !checkObjectName(f.name)) continue;
    const dest = join(base, 'storage', f.bucket, ...f.name.split('/'));
    mkdirSync(dirname(dest), { recursive: true });
    c.decryptChecked(c.blobPath(f.sha256), dest, f);
    files++;
  }
  const tmp = join(base, `config.json.tmp`);
  c.decryptChecked(join(root, ...m.config.path.split('/')), tmp, m.config);
  const cfg = JSON.parse(readFileSync(tmp, 'utf8')) as Record<string, string>;
  rmSync(tmp, { force: true });
  let n = 0;
  for (const [name, b64] of Object.entries(cfg)) {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(name) || name.startsWith('.')) continue;
    writeFileSync(join(base, 'config', name), Buffer.from(b64, 'base64'));
    n++;
  }
  return { files, config_files: n };
}
