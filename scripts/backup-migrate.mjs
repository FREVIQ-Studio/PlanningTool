// 모든 v1 스냅샷을 검증한 뒤 기존 평문 manifest와 미러를 제거한다.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnv } from './lib/env.mjs';
import { archiveCrypto, backupPassword, readArchive, writeArchive } from './lib/backup-crypto.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = resolve(root, loadEnv(root).BACKUP_DIR || 'backups');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function migrateLegacyBackups(dir, password) {
  const entries = readdirSync(dir, { withFileTypes: true });
  const legacy = entries.filter((entry) => entry.isDirectory() && /^\d{8}-\d{4}$/.test(entry.name)
    && existsSync(join(dir, entry.name, 'manifest.json'))).map((entry) => entry.name);
  const verifiedLegacy = new Map();
  for (const name of legacy) {
    const source = readArchive(join(dir, name), password);
    const target = join(dir, `backup-${name}-migrated`);
    const partial = target + '.partial';
    const dump = source.dump();
    const manifest = { ...source.manifest, kind: source.manifest.attachments_skipped ? 'db_only' : 'full' };
    if (!existsSync(target)) {
      mkdirSync(partial);
      try {
        mkdirSync(join(partial, 'attachments'));
        const writer = writeArchive(partial, archiveCrypto(password));
        writer.json('db.json.enc', dump);
        for (const entry of manifest.attachments) {
          const bytes = source.attachment(entry.id);
          if (entry.sha256 !== digest(bytes)) throw new Error(`원본 첨부 해시 불일치: ${entry.id}`);
          writer.bytes(`attachments/${entry.id}.enc`, bytes);
        }
        writer.manifest(manifest);
        verify(readArchive(partial, password), dump, manifest);
        renameSync(partial, target);
      } finally { if (existsSync(partial)) rmSync(partial, { recursive: true }); }
    }
    verify(readArchive(target, password), dump, manifest);
    verifiedLegacy.set(name, manifest);
  }
  // 원본 manifest를 마지막까지 남겨 두면 미러 정리 중 중단돼도 이행을 이어갈 수 있다.
  for (const id of new Set([...verifiedLegacy.values()].flatMap((manifest) => manifest.attachments.map((entry) => entry.id)))) {
    const file = join(dir, 'attachments', id);
    if (existsSync(file)) rmSync(file);
  }
  for (const [name] of verifiedLegacy) {
    rmSync(join(dir, name, 'manifest.json'));
    rmSync(join(dir, name, 'db.json.enc'));
  }
  return verifiedLegacy.size;
}

function verify(archive, dump, manifest) {
  if (JSON.stringify(archive.dump()) !== JSON.stringify(dump) || JSON.stringify(archive.manifest) !== JSON.stringify(manifest)
      || manifest.attachments.some((entry) => digest(archive.attachment(entry.id)) !== entry.sha256)) {
    throw new Error('암호화 백업 검증 실패');
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { console.log(`검증 및 이행 완료: ${migrateLegacyBackups(dir, await backupPassword())}개 백업`); }
  catch (error) { console.error(`백업 이행 실패: ${error.message}`); process.exitCode = 1; }
}
