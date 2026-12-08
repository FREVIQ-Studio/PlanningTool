// @vitest-environment node
import { createCipheriv, createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { archiveCrypto, readArchive, writeArchive } from './lib/backup-crypto.mjs';
import { migrateLegacyBackups } from './backup-migrate.mjs';

it('상대경로가 다른 파일은 같은 키로 복호화할 수 없다', () => {
  const archive = archiveCrypto('local-test-passphrase');
  const body = archive.seal('db.json.enc', Buffer.from('한글 백업'));
  expect(archive.open('db.json.enc', body).toString()).toBe('한글 백업');
  expect(() => archive.open('manifest.json.enc', body)).toThrow();
});

it('v1 백업 검증 실패 시 평문을 보존하고 성공 시 검증된 암호문을 남긴다', () => {
  const folder = mkdtempSync(join(tmpdir(), 'pt-migrate-test-'));
  const name = '20261201-0200';
  const pass = 'local-test-passphrase';
  const id = randomUUID();
  const fixture = Buffer.from('기존 첨부 파일');
  const dump = { format: 'planningtool-backup-1', auth: { users: [] }, public: { builds: [] }, sequences: {} };
  try {
    mkdirSync(join(folder, name));
    mkdirSync(join(folder, 'attachments'));
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', scryptSync(pass, salt, 32), iv);
    const payload = Buffer.concat([cipher.update(JSON.stringify(dump)), cipher.final()]);
    const header = { v: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
    writeFileSync(join(folder, name, 'db.json.enc'), Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), payload]));
    const manifest = join(folder, name, 'manifest.json');
    const mirror = join(folder, 'attachments', id);
    writeFileSync(manifest, JSON.stringify({ attachments: [{ id, sha256: createHash('sha256').update(fixture).digest('hex') }] }));
    writeFileSync(mirror, Buffer.from('손상'));
    expect(() => migrateLegacyBackups(folder, pass)).toThrow('원본 첨부 해시 불일치');
    expect(existsSync(manifest)).toBe(true);
    expect(existsSync(mirror)).toBe(true);
    writeFileSync(mirror, fixture);
    expect(migrateLegacyBackups(folder, pass)).toBe(1);
    expect(existsSync(manifest)).toBe(false);
    expect(existsSync(mirror)).toBe(false);
    const archive = readArchive(join(folder, 'backup-' + name + '-migrated'), pass);
    expect(archive.dump()).toEqual(dump);
    expect(archive.attachment(id)).toEqual(fixture);
  } finally { rmSync(folder, { recursive: true }); }
});

it('manifest도 암호화하고 증분 디렉터리는 원본 DB에서 복원한다', () => {
  const folder = mkdtempSync(join(tmpdir(), 'pt-test-'));
  const pass = 'fixture-passphrase';
  const sourceName = 'backup-2026-12-01';
  const source = join(folder, sourceName);
  const next = join(folder, 'backup-2026-12-02');
  try {
    mkdirSync(source);
    mkdirSync(next);
    const original = writeArchive(source, archiveCrypto(pass));
    original.json('db.json.enc', { profiles: ['기획팀'] });
    original.manifest({ kind: 'full', attachments: [] });
    const incremental = writeArchive(next, archiveCrypto(pass));
    incremental.manifest({ kind: 'full', attachments: [], db_ref: sourceName });
    const disk = readFileSync(join(next, 'manifest.json.enc')).toString();
    expect(disk).not.toContain(sourceName);
    expect(readArchive(next, pass).dump()).toEqual({ profiles: ['기획팀'] });
    expect(() => readArchive(next, 'different-fixture-key')).toThrow();
  } finally { rmSync(folder, { recursive: true }); }
});
