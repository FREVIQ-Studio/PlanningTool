// 백업·복구·업데이트 하위 명령의 본체 (설계 12.5, 12.6, 12.8; 설치 계약 messenger/installer/README.md)
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as age from '../src/ops/age';
import {
  BackupError, applyRetention, backupService, dailyDue, keyInfo, keygen, listBackups, localDate, readLastBackup, restore, rollbackInfo,
  runBackup, verifyBackup,
} from '../src/ops/backup';
import { snapshot, writeStatus } from '../src/ops/maintenance';
import { ReleaseError, verifyMinisign } from '../src/ops/release';
import { lastBackupAt } from '../src/http/routes';
import { Db } from '../src/db/db';
import { TestServer, U } from './helpers';
import { SERVER_VERSION } from '../src/version';

const PASS = '오너의 백업 암호 123';
const LOGN = 10; // 시험용. 실제 recovery-key.age는 logN 18
let root: string;
let cloud: string;
let caddy: string;
let s: TestServer;
let pub: string;
const cfg = () => s.ctx.config;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'fm-bk-'));
  cloud = join(root, 'cloud');
  caddy = join(root, 'caddy');
  mkdirSync(join(caddy, 'pki', 'authorities', 'local'), { recursive: true });
  writeFileSync(join(caddy, 'pki', 'authorities', 'local', 'root.crt'), '-----BEGIN CERTIFICATE-----\nroot\n-----END CERTIFICATE-----\n');
  writeFileSync(join(caddy, 'pki', 'authorities', 'local', 'root.key'), 'root-key-bytes');
  pub = keygen(join(cloud, 'FolioMessenger', 'recovery-key.age'), PASS, LOGN).public_key;
  s = await TestServer.start({ config: { cloud_dir: cloud, caddy_data_dir: caddy, backup: { public_key: pub } } });
  const { token } = await s.login(U.editor);
  const ch = (await s.call('channelCreate', { token, body: { kind: 'public', name: '백업' } })).body.channel.id;
  const up = await s.upload(token, Buffer.from('첨부 내용'), 'a.txt', 'text/plain');
  await s.call('messageSend', { token, params: { channel_id: ch }, body: { body: '백업 전 글', file_ids: [up.body.file.id] } });
});
afterAll(async () => {
  await s.stop();
  rmSync(root, { recursive: true, force: true });
});

describe('age', () => {
  it('round-trips across chunk boundaries for both recipient kinds', () => {
    const id = age.generateIdentity();
    expect(age.parseIdentity(id.secret).recipient).toBe(id.recipient);
    for (const n of [0, 1, 65536, 65537, 140000]) {
      const p = Buffer.alloc(n, n % 251);
      const c = age.encrypt(p, [{ kind: 'x25519', publicKey: age.parseRecipient(id.recipient) }]);
      expect(age.decrypt(c, { kind: 'x25519', priv: age.parseIdentity(id.secret).priv }).equals(p)).toBe(true);
    }
    const c = age.encrypt(Buffer.from('x'), [{ kind: 'scrypt', passphrase: 'pw', logN: LOGN }]);
    expect(() => age.decrypt(c, { kind: 'scrypt', passphrase: 'nope' })).toThrow(age.AgeError);
  });

  it('streams files and detects tampering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-age-'));
    try {
      const id = age.generateIdentity();
      const src = join(dir, 'src');
      const data = Buffer.alloc(200_000);
      for (let i = 0; i < data.length; i++) data[i] = (i * 31) & 255;
      writeFileSync(src, data);
      age.encryptFile(src, join(dir, 'enc'), [{ kind: 'x25519', publicKey: age.parseRecipient(id.recipient) }]);
      const n = age.decryptFile(join(dir, 'enc'), join(dir, 'out'), { kind: 'x25519', priv: age.parseIdentity(id.secret).priv });
      expect(n).toBe(data.length);
      expect(readFileSync(join(dir, 'out')).equals(data)).toBe(true);
      const enc = readFileSync(join(dir, 'enc'));
      enc[enc.length - 100] ^= 1;
      writeFileSync(join(dir, 'bad'), enc);
      expect(() => age.decryptFile(join(dir, 'bad'), join(dir, 'out2'), { kind: 'x25519', priv: age.parseIdentity(id.secret).priv })).toThrow(/인증/);
      expect(existsSync(join(dir, 'out2'))).toBe(false);
      const other = age.generateIdentity();
      expect(() => age.decrypt(readFileSync(join(dir, 'enc')), { kind: 'x25519', priv: age.parseIdentity(other.secret).priv })).toThrow(age.AgeError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bech32 rejects a bad checksum', () => {
    const id = age.generateIdentity();
    const bad = id.recipient.slice(0, -1) + (id.recipient.endsWith('q') ? 'p' : 'q');
    expect(() => age.parseRecipient(bad)).toThrow(/검사합/);
  });
});

describe('keys', () => {
  it('keygen refuses to overwrite; key-info needs the right passphrase (exit code 3)', () => {
    const rec = join(cloud, 'FolioMessenger', 'recovery-key.age');
    expect(() => keygen(rec, PASS, LOGN)).toThrow(/이미/);
    expect(keyInfo(rec, PASS).public_key).toBe(pub);
    try {
      keyInfo(rec, 'wrong passphrase');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(BackupError);
      expect((e as BackupError).exitCode).toBe(3);
    }
    expect(() => keygen(join(root, 'short.age'), 'short', LOGN)).toThrow(/8자/);
  });
});

describe('daily backup', () => {
  it('writes db, extra, files and manifest, then dedupes attachments on the next run', async () => {
    const now = Date.now();
    await snapshot(s.ctx.db, cfg().paths.backupsLocal, now);
    const r1 = await runBackup(cfg(), { now, requestId: 'req-1' });
    expect(r1).toMatchObject({ ok: true, files_added: 1, files_total: 1, missing_files: 0, caddy_files: 2 });
    expect(r1.caddy_warning).toBeUndefined();
    const fm = join(cloud, 'FolioMessenger');
    const day = localDate(now);
    expect(existsSync(join(fm, 'db', `${day}.db.age`))).toBe(true);
    expect(existsSync(join(fm, 'extra', `${day}.json.age`))).toBe(true);
    expect(existsSync(join(fm, 'manifest', `${day}.json.age`))).toBe(true);
    expect(existsSync(join(fm, 'README.txt'))).toBe(true);
    expect(readdirSync(join(fm, 'files'))).toHaveLength(1);
    const last = readLastBackup(cfg())!;
    expect(last).toMatchObject({ ok: true, request_id: 'req-1', files_added: 1, caddy_files: 2 });
    expect(lastBackupAt(s.ctx)).toBe(last.last_success_at);
    expect(existsSync(cfg().paths.backupLock)).toBe(false);
    // 백업 내용은 공개 키로만 암호화돼 평문이 보이지 않는다
    expect(readFileSync(join(fm, 'db', `${day}.db.age`)).includes(Buffer.from('백업 전 글'))).toBe(false);

    const r2 = await runBackup(cfg(), { now: now + 1000 });
    expect(r2.files_added).toBe(0);
    expect(r2.stamp).toMatch(new RegExp(`^${day}\\.\\d{6}$`));
    expect(listBackups(cfg()).dates).toEqual([day]);
    // 같은 날 둘째 백업이 최신이다(날짜만인 stamp는 그날 첫 백업)
    expect(listBackups(cfg()).stamps[0]).toBe(r2.stamp);
    expect(verifyBackup(cfg(), PASS).stamp).toBe(r2.stamp);
  });

  it('records a failure without moving the last success time, and respects the lock', async () => {
    const before = readLastBackup(cfg())!.last_success_at;
    writeFileSync(cfg().paths.backupLock, 'busy');
    await expect(runBackup(cfg())).rejects.toThrow(/진행 중/);
    const last = readLastBackup(cfg())!;
    expect(last.ok).toBe(false);
    expect(last.last_success_at).toBe(before);
    expect(lastBackupAt(s.ctx)).toBe(before);
    rmSync(cfg().paths.backupLock);
  });

  it('사설 CA를 읽지 못하면 백업은 만들되 caddy_files 0과 까닭을 남긴다(예전에는 조용히 빠졌다)', async () => {
    const cloud2 = join(root, 'cloud-ca', 'FolioMessenger');
    mkdirSync(cloud2, { recursive: true });
    // 폴더 자리에 파일: stat은 되고 목록 읽기가 실패한다(권한 오류와 같은 길)
    const badData = join(root, 'caddy-bad');
    mkdirSync(join(badData, 'pki', 'authorities'), { recursive: true });
    writeFileSync(join(badData, 'pki', 'authorities', 'local'), 'x');
    const lb = join(root, 'last-ca.json');
    const other = { ...cfg(), paths: { ...cfg().paths, cloudRoot: cloud2, caddyData: badData, lastBackup: lb, backupLock: join(root, 'ca.lock') } };
    const r = await runBackup(other, { freshSnapshot: true });
    expect(r).toMatchObject({ ok: true, caddy_files: 0 });
    expect(r.caddy_warning).toMatch(/사설 CA/);
    expect(JSON.parse(readFileSync(lb, 'utf8'))).toMatchObject({ ok: true, caddy_files: 0, caddy_warning: r.caddy_warning });
    // 폴더가 아예 없으면(공인 인증서 모드) 경고 없이 0
    const none = { ...other, paths: { ...other.paths, caddyData: join(root, 'caddy-none') } };
    const r2 = await runBackup(none, { freshSnapshot: true });
    expect(r2).toMatchObject({ ok: true, caddy_files: 0 });
    expect(r2.caddy_warning).toBeUndefined();
  });

  it('needs only <cloud>/FolioMessenger (the service account cannot see the folders above it)', async () => {
    const other = { ...cfg(), paths: { ...cfg().paths, cloudRoot: join(root, 'cloud-missing', 'FolioMessenger') } };
    await expect(runBackup(other)).rejects.toThrow(/클라우드 백업 폴더가 없습니다/);
    mkdirSync(join(root, 'cloud-missing'), { recursive: true });
    await expect(runBackup(other)).rejects.toThrow(/클라우드 백업 폴더가 없습니다/); // 위 폴더만 있어도 새로 만들지 않는다
  });

  it('verifies the latest backup against the manifest and refuses a wrong passphrase', () => {
    const v = verifyBackup(cfg(), PASS);
    expect(v.checked).toBe(3); // db, extra, 첨부 1
    expect(() => verifyBackup(cfg(), 'wrong passphrase')).toThrow(BackupError);
  });

  it('detects a tampered attachment blob', () => {
    const dir = join(cloud, 'FolioMessenger', 'files');
    const sub = readdirSync(dir)[0]!;
    const blob = join(dir, sub, readdirSync(join(dir, sub))[0]!);
    const orig = readFileSync(blob);
    const bad = Buffer.from(orig);
    bad[bad.length - 5] ^= 1;
    writeFileSync(blob, bad);
    try {
      expect(() => verifyBackup(cfg(), PASS)).toThrow();
    } finally {
      writeFileSync(blob, orig);
    }
  });

  it('restores into an empty folder: hashes, integrity, sessions cleared, new epoch, private CA; the server runs on it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-restore-'));
    const target = join(dir, 'data');
    const caddyNew = join(dir, 'caddy');
    mkdirSync(join(caddyNew, 'certificates', 'local', '203.0.113.7'), { recursive: true });
    writeFileSync(join(caddyNew, 'certificates', 'local', '203.0.113.7', '203.0.113.7.crt'), 'old-leaf');
    try {
      const oldEpoch = s.ctx.db.get<{ e: string }>('select instance_epoch as e from workspace')!.e;
      const r = restore(cfg(), { date: localDate(Date.now()), target, caddyData: caddyNew, passphrase: PASS });
      expect(r).toMatchObject({ files: 1, missing_files: 0, caddy_files: 2 });
      expect(r.epoch).not.toBe(oldEpoch);
      expect(readFileSync(join(caddyNew, 'pki', 'authorities', 'local', 'root.key'), 'utf8')).toBe('root-key-bytes');
      // 지금 CA가 낸 서버 인증서는 지워 Caddy가 복구한 CA로 새로 내게 한다
      expect(existsSync(join(caddyNew, 'certificates', 'local'))).toBe(false);
      const db = new Db(join(target, 'db', 'messenger.db'));
      expect(db.get<{ n: number }>('select count(*) as n from sessions')!.n).toBe(0);
      expect(db.get<{ n: number }>('select count(*) as n from used_tickets')!.n).toBe(0);
      expect(db.get<{ b: string }>("select body as b from messages where body = '백업 전 글'")).toBeTruthy();
      db.close();
      expect(() => restore(cfg(), { date: localDate(Date.now()), target, caddyData: null, passphrase: PASS })).toThrow(/비어 있지/);

      // 복구한 데이터로 서버를 띄우고 붙는다
      const s2 = await TestServer.start({ dir });
      try {
        const { token } = await s2.login(U.viewer);
        const sync = await s2.call('sync', { token });
        expect(sync.body.epoch).toBe(r.epoch);
        const ch = sync.body.channels.find((c: { name: string }) => c.name === '일반');
        expect(ch).toBeTruthy();
      } finally {
        await s2.stop(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('backup service', () => {
  it('handles run-now.json once and reports its request id', async () => {
    writeFileSync(cfg().paths.runNow, JSON.stringify({ request_id: 'from-script', requested_at: new Date().toISOString() }));
    await backupService(cfg(), { once: true });
    expect(existsSync(cfg().paths.runNow)).toBe(false);
    expect(readLastBackup(cfg())).toMatchObject({ ok: true, request_id: 'from-script' });
  });

  it('run-now(지금 백업)은 2시간 안의 로컬 스냅샷이 있어도 지금 DB를 담는다', async () => {
    await snapshot(s.ctx.db, cfg().paths.backupsLocal, Date.now()); // 새 첨부보다 앞선 스냅샷
    const { token } = await s.login(U.editor);
    const up = await s.upload(token, Buffer.from('스냅샷 뒤 첨부'), 'late.txt', 'text/plain');
    const ch = (await s.call('channelCreate', { token, body: { kind: 'public', name: '늦은-글' } })).body.channel.id;
    await s.call('messageSend', { token, params: { channel_id: ch }, body: { body: '스냅샷 뒤 글', file_ids: [up.body.file.id] } });
    const total = (s.ctx.db.get<{ n: number }>("select count(distinct sha256) as n from files where status = 'ready'"))!.n;
    writeFileSync(cfg().paths.runNow, JSON.stringify({ request_id: 'fresh' }));
    await backupService(cfg(), { once: true });
    expect(readLastBackup(cfg())).toMatchObject({ ok: true, request_id: 'fresh', files_added: 1 });
    expect(readdirSync(join(cloud, 'FolioMessenger', 'files'), { recursive: true }).filter((n) => String(n).endsWith('.age'))).toHaveLength(total);
  });

  it('picks up run-now.json while running and stops on abort', async () => {
    const ac = new AbortController();
    const loop = backupService(cfg(), { signal: ac.signal, pollMs: 20 });
    writeFileSync(cfg().paths.runNow, JSON.stringify({ request_id: 'live' }));
    for (let i = 0; i < 200 && readLastBackup(cfg())?.request_id !== 'live'; i++) await new Promise((r) => setTimeout(r, 25));
    ac.abort();
    await loop;
    expect(readLastBackup(cfg()), JSON.stringify(readLastBackup(cfg()))).toMatchObject({ ok: true, request_id: 'live' });
  });

  it('daily due: after the time of day, unless a backup already succeeded after it', () => {
    const at = (h: number, m = 0) => new Date(2026, 11, 11, h, m).getTime();
    expect(dailyDue(at(3, 0), '03:30', null)).toBe(false);
    expect(dailyDue(at(3, 31), '03:30', null)).toBe(true);
    expect(dailyDue(at(9), '03:30', new Date(at(3, 31)).toISOString())).toBe(false);
    expect(dailyDue(at(9), '03:30', new Date(at(2)).toISOString())).toBe(true);
  });

  it('retention keeps the latest N plus monthly ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-ret-'));
    try {
      mkdirSync(join(dir, 'manifest'));
      mkdirSync(join(dir, 'db'));
      const days = ['2026-09-30', '2026-10-15', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03'];
      for (const d of days) {
        writeFileSync(join(dir, 'manifest', `${d}.json.age`), 'm');
        writeFileSync(join(dir, 'db', `${d}.db.age`), 'd');
      }
      expect(applyRetention(dir, 2, 2)).toBe(3); // 남는 것: 11-02, 11-03(최근 2) + 10-31, 11-03(월별 2)
      expect(readdirSync(join(dir, 'manifest')).sort()).toEqual(['2026-10-31.json.age', '2026-11-02.json.age', '2026-11-03.json.age']);
      expect(readdirSync(join(dir, 'db'))).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('rollback-info and status', () => {
  it('counts messages written since the pre-update copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-rb-'));
    try {
      const snap = await snapshot(s.ctx.db, dir, Date.now());
      const copy = join(dir, 'pre-update.db');
      copyFileSync(snap.db, copy);
      const { token } = await s.login(U.editor);
      const ch = (await s.call('channelCreate', { token, body: { kind: 'public', name: '되돌리기' } })).body.channel.id;
      for (const b of ['하나', '둘']) await s.call('messageSend', { token, params: { channel_id: ch }, body: { body: b } });
      expect(rollbackInfo(cfg(), copy)).toMatchObject({ messages_since: 2, schema_changed: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes run/status.json', () => {
    writeStatus(s.ctx);
    const st = JSON.parse(readFileSync(cfg().paths.status, 'utf8'));
    expect(st).toMatchObject({ connections: 0, version: SERVER_VERSION });
    expect(st.db_bytes).toBeGreaterThan(0);
    expect(st.files_bytes).toBeGreaterThan(0);
  });
});

describe('verify-release (minisign)', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keyId = Buffer.from('0123456789abcdef', 'hex');
  const pk = Buffer.concat([Buffer.from('Ed'), keyId, Buffer.from((publicKey.export({ format: 'jwk' }) as { x: string }).x, 'base64url')]).toString('base64');
  const data = Buffer.from('release zip bytes');
  const sigFile = (alg: 'ED' | 'Ed', id = keyId, body = data) => {
    const msg = alg === 'ED' ? createHash('blake2b512').update(body).digest() : body;
    const sig = sign(null, msg, privateKey);
    const trusted = 'timestamp:1800000000\tfile:folio-messenger-server-0.1.0-win-x64.zip';
    const global = sign(null, Buffer.concat([sig, Buffer.from(trusted)]), privateKey);
    return `untrusted comment: signature from minisign secret key\n${Buffer.concat([Buffer.from(alg), id, sig]).toString('base64')}\ntrusted comment: ${trusted}\n${global.toString('base64')}\n`;
  };

  it('accepts prehashed and legacy signatures, also base64-wrapped (Tauri style)', () => {
    expect(verifyMinisign(data, sigFile('ED'), pk).prehashed).toBe(true);
    expect(verifyMinisign(data, sigFile('Ed'), pk).prehashed).toBe(false);
    expect(verifyMinisign(data, Buffer.from(sigFile('ED')).toString('base64'), pk).trusted_comment).toContain('file:');
  });

  it('rejects a changed file, another key, or an edited trusted comment', () => {
    expect(() => verifyMinisign(Buffer.from('other'), sigFile('ED'), pk)).toThrow(ReleaseError);
    expect(() => verifyMinisign(data, sigFile('ED', Buffer.alloc(8, 1)), pk)).toThrow(/믿는 키/);
    const edited = sigFile('ED').replace('timestamp:1800000000', 'timestamp:1900000000');
    expect(() => verifyMinisign(data, edited, pk)).toThrow(/신뢰 주석/);
    // 내장 키(앱 업데이트 키)로는 이 시험 서명이 통과하지 않는다
    expect(() => verifyMinisign(data, sigFile('ED'))).toThrow(ReleaseError);
  });
});
