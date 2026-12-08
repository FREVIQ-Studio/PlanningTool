import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const uuid = /^[0-9a-f-]{36}$/i;
const archiveName = /^backup-[0-9TZ-]+(?:-dbonly|-migrated)?$/;
const manifestPath = 'manifest.json.enc';
const dbPath = 'db.json.enc';

export async function backupPassword() {
  const { Entry } = await import('@napi-rs/keyring');
  const password = new Entry('planningtool-backup', 'archive').getPassword() ?? process.env.BACKUP_PASSPHRASE;
  if (!password || password.length < 12) throw new Error('planningtool-backup 자격 증명에 12자 이상의 백업 암호를 설정하세요.');
  return password;
}

export function archiveCrypto(password, salt = randomBytes(16)) {
  const master = scryptSync(password, salt, 32);
  const key = (path) => Buffer.from(hkdfSync('sha256', master, salt, Buffer.from(path), 32));
  return {
    seal(path, bytes) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key(path), iv);
      cipher.setAAD(Buffer.from(path));
      const payload = Buffer.concat([cipher.update(bytes), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), payload]);
    },
    open(path, bytes) {
      if (bytes.length < 28) throw new Error('손상된 암호문');
      const decipher = createDecipheriv('aes-256-gcm', key(path), bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(path));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    },
    salt,
  };
}

export function writeArchive(dir, crypto) {
  return {
    bytes(path, bytes) { writeFileSync(join(dir, path), crypto.seal(path, bytes), { flag: 'wx' }); },
    json(path, value) { this.bytes(path, Buffer.from(JSON.stringify(value))); },
    manifest(value) {
      const header = Buffer.from(JSON.stringify({ v: 2, salt: crypto.salt.toString('base64') }) + '\n');
      const body = crypto.seal(manifestPath, Buffer.from(JSON.stringify(value)));
      writeFileSync(join(dir, manifestPath), Buffer.concat([header, body]), { flag: 'wx' });
    },
  };
}

function headerAndBody(file) {
  const bytes = readFileSync(file);
  const newline = bytes.indexOf(10);
  if (newline < 0 || newline > 4096) throw new Error('백업 머리말이 손상되었습니다.');
  return [JSON.parse(bytes.subarray(0, newline).toString()), bytes.subarray(newline + 1)];
}

function legacyDump(dir, password) {
  const [header, body] = headerAndBody(join(dir, dbPath));
  if (header.v !== 1) throw new Error('지원하지 않는 백업 형식입니다.');
  const key = scryptSync(password, Buffer.from(header.salt, 'base64'), 32);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(header.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]));
}

export function readArchive(dir, password) {
  if (!existsSync(join(dir, manifestPath))) {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    return { manifest, dump: () => legacyDump(dir, password), attachment(id) {
      if (!uuid.test(id)) throw new Error('첨부 ID 형식이 올바르지 않습니다.');
      return readFileSync(join(dir, '..', 'attachments', id));
    } };
  }
  const [header, body] = headerAndBody(join(dir, manifestPath));
  if (header.v !== 2) throw new Error('지원하지 않는 백업 형식입니다.');
  const crypto = archiveCrypto(password, Buffer.from(header.salt, 'base64'));
  const manifest = JSON.parse(crypto.open(manifestPath, body));
  const open = (path) => crypto.open(path, readFileSync(join(dir, path)));
  return {
    manifest,
    dump() {
      if (!manifest.db_ref) return JSON.parse(open(dbPath));
      if (!archiveName.test(manifest.db_ref) || basename(dir) === manifest.db_ref) throw new Error('DB 백업 참조가 올바르지 않습니다.');
      const source = readArchive(join(dirname(dir), manifest.db_ref), password);
      if (source.manifest.db_ref) throw new Error('DB 백업 참조는 원본을 가리켜야 합니다.');
      return source.dump();
    },
    attachment(id) {
      if (!uuid.test(id)) throw new Error('첨부 ID 형식이 올바르지 않습니다.');
      return open(`attachments/${id}.enc`);
    },
  };
}
