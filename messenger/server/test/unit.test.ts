// 순수 함수와 운영 작업 단위 시험: 본문 처리, 프레임 해석, 형식 판정, 설정, 스냅샷·무결성·복구 준비·정리.
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractMentions, extractRefs, indexTokens, likeEscape, planSearch, preview, sanitizeFileName, toSearchText } from '../src/services/text';
import { FrameParser, OP, acceptKey, closePayload, encodeFrame } from '../src/realtime/wsframe';
import { checkName, classify, sniff, usageLevel } from '../src/services/files';
import { ConfigSchema, loadConfigFile, resolveConfig } from '../src/config';
import { Db, migrate, openDb, schemaVersion } from '../src/db/db';
import { MIGRATIONS } from '../src/db/migrations';
import { integrity, prepareRestore, pruneSnapshots, snapshot, stamp } from '../src/ops/maintenance';
import { FixedWindow, TokenBucket, AuthFailureGuard } from '../src/ratelimit';
import { ApiError } from '../src/util/errors';
import { parsePublicKey } from '../src/auth/signed';
import { generateKeyPairSync } from 'node:crypto';
import { TestServer, U } from './helpers';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'fm-unit-'));
  dirs.push(d);
  return d;
};
/** 마이그레이션을 더해도 이 시험을 고치지 않게 */
const LATEST = MIGRATIONS[MIGRATIONS.length - 1]!.version;
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const reasonOf = (f: () => unknown): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof ApiError ? e.reason : String(e);
  }
};

describe('text', () => {
  const uid = 'E0000000-0000-4000-8000-000000000002';
  it('extracts mentions and lowercases ids', () => {
    expect(extractMentions(`@[김](${uid}) @[채널](channel) @[a](not-a-uuid) @[여기](here)`)).toEqual({ users: [uid.toLowerCase()], channel: true, here: true });
    expect(extractMentions('@김 일반 글')).toEqual({ users: [], channel: false, here: false });
  });
  it('search text and preview hide ids', () => {
    expect(toSearchText(`@[김기획](${uid}) 봐요 #[일반](c:3)`)).toBe('김기획 봐요 일반');
    expect(preview('a\n\n  b', 200)).toBe('a b');
    expect([...preview('가'.repeat(300))].length).toBe(200);
  });
  it('extracts share codes', () => {
    const refs = extractRefs('DOC-12@v3, ITEM-45@DOC-12@v2, ISSUE-311 BUILD-0.0.3 MSG-9 xDOC-1 DOC-0');
    expect(refs).toEqual([
      { kind: 'doc', target: '12', version: 3 },
      { kind: 'item', target: '45', version: 2 },
      { kind: 'issue', target: '311', version: 0 },
      { kind: 'build', target: '0.0.3', version: 0 },
      { kind: 'msg', target: '9', version: 0 },
    ]);
  });
  it('bigram tokens and search plans', () => {
    expect(indexTokens('전투시스템 OK')).toBe('전투 투시 시스 스템 ok');
    expect(indexTokens('Ａ')).toBe('a'); // NFKC
    expect(planSearch('전투시스템')).toEqual({ match: '("전투" + "투시" + "시스" + "스템")', likes: [] });
    expect(planSearch('빌드 물')).toEqual({ match: '"빌드"', likes: ['물'] });
    expect(planSearch('"" AND * (')).toEqual({ match: '("an" + "nd")', likes: [] });
    expect(planSearch('   ')).toEqual({ match: null, likes: [] });
  });
  it('escapes LIKE and sanitizes file names', () => {
    expect(likeEscape('50%_\\')).toBe('50\\%\\_\\\\');
    expect(sanitizeFileName('a‮txt.exe')).toBe('atxt.exe');
    expect(sanitizeFileName('..')).toBe('file');
    expect(sanitizeFileName('a/b:c.txt. ')).toBe('a_b_c.txt');
    const long = sanitizeFileName('가'.repeat(300) + '.png');
    expect([...long].length).toBe(200);
    expect(long.endsWith('.png')).toBe(true);
  });
});

describe('wsframe', () => {
  const collect = (requireMask = true, max = 1024) => {
    const got: { text: string[]; close: [number, string][]; err: [number, string][]; ping: number } = { text: [], close: [], err: [], ping: 0 };
    const p = new FrameParser({
      onText: (t) => got.text.push(t),
      onClose: (c, r) => got.close.push([c, r]),
      onError: (c, r) => got.err.push([c, r]),
      onPing: () => got.ping++,
    }, max, requireMask);
    return { p, got };
  };
  it('computes the RFC6455 accept key', () => {
    expect(acceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });
  it('parses masked frames split across chunks', () => {
    const { p, got } = collect();
    const f = encodeFrame(OP.TEXT, Buffer.from('안녕'.repeat(50)), true);
    for (const b of f) p.push(Buffer.from([b]));
    expect(got.text).toEqual(['안녕'.repeat(50)]);
  });
  it('reassembles fragments with an interleaved ping', () => {
    const { p, got } = collect();
    const a = encodeFrame(OP.TEXT, Buffer.from('he'), true);
    a[0] = a[0]! & 0x7f; // FIN 끔
    const b = encodeFrame(OP.CONT, Buffer.from('llo'), true);
    p.push(Buffer.concat([a, encodeFrame(OP.PING, Buffer.alloc(0), true), b]));
    expect(got.text).toEqual(['hello']);
    expect(got.ping).toBe(1);
  });
  it('rejects unmasked client frames, bad utf-8, oversize and reserved bits', () => {
    let c = collect();
    c.p.push(encodeFrame(OP.TEXT, Buffer.from('x'), false));
    expect(c.got.err[0]![0]).toBe(1002);
    c = collect();
    c.p.push(encodeFrame(OP.TEXT, Buffer.from([0xff, 0xfe]), true));
    expect(c.got.err[0]![0]).toBe(1007);
    c = collect(true, 10);
    c.p.push(encodeFrame(OP.TEXT, Buffer.alloc(100, 0x61), true));
    expect(c.got.err[0]![0]).toBe(1009);
    c = collect();
    const f = encodeFrame(OP.TEXT, Buffer.from('x'), true);
    f[0] = f[0]! | 0x40;
    c.p.push(f);
    expect(c.got.err[0]![0]).toBe(1002);
  });
  it('reads close codes and long lengths', () => {
    const { p, got } = collect(true, 1 << 20);
    p.push(encodeFrame(OP.TEXT, Buffer.alloc(70000, 0x62), true));
    p.push(encodeFrame(OP.CLOSE, closePayload(4001, 'session'), true));
    expect(got.text[0]!.length).toBe(70000);
    expect(got.close).toEqual([[4001, 'session']]);
  });
});

describe('files classify', () => {
  const png = (w: number, h: number) => {
    const b = Buffer.alloc(33);
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b, 0);
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
  };
  it('sniffs magic bytes', () => {
    expect(sniff(png(1, 1))).toBe('png');
    expect(sniff(Buffer.from('%PDF-1.7'))).toBe('pdf');
    expect(sniff(Buffer.from('PK\x03\x04'))).toBe('zip');
    expect(sniff(Buffer.from('MZ\x90\x00'))).toBe('pe');
    expect(sniff(Buffer.from('hello'))).toBeNull();
  });
  it('classifies and checks dimensions', () => {
    expect(classify(png(640, 480), 'png', 'image/png')).toEqual({ content_type: 'image/png', width: 640, height: 480 });
    expect(reasonOf(() => classify(png(20000, 10), 'png', 'image/png'))).toBe('image_too_large');
    expect(reasonOf(() => classify(Buffer.from('hello'), 'png', 'application/octet-stream'))).toBe('file_type_mismatch');
    expect(reasonOf(() => classify(Buffer.from('MZ....'), 'txt', 'text/plain'))).toBe('file_type_blocked');
    expect(classify(Buffer.from('PK\x03\x04'), 'docx', 'application/octet-stream').content_type).toContain('wordprocessingml');
  });
  it('checks names on the last two extensions', () => {
    expect(reasonOf(() => checkName('a.exe'))).toBe('file_type_blocked');
    expect(reasonOf(() => checkName('a.exe.txt'))).toBe('file_type_blocked');
    expect(reasonOf(() => checkName('a.tar.gz'))).toBeNull();
    expect(checkName('보고서.PDF').ext).toBe('pdf');
  });
  it('usage levels', () => {
    expect([0.5, 0.7, 0.85, 0.95].map((r) => usageLevel(r * 100, 100))).toEqual(['ok', 'caution', 'limit', 'critical']);
  });
});

describe('ticket public key formats', () => {
  it('raw 32바이트, SPKI DER base64, SPKI PEM을 받고 다른 길이는 거부한다', () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const want = der.subarray(12).toString('hex');
    const raw = (k: string) => parsePublicKey(k).export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
    expect(raw(der.subarray(12).toString('base64'))).toBe(want);
    expect(raw(der.subarray(12).toString('base64url'))).toBe(want);
    expect(raw(der.toString('base64'))).toBe(want); // 설치 계약 defaults.json 예("MCowBQYDK2VwAyEA…")
    expect(raw(publicKey.export({ type: 'spki', format: 'pem' }) as string)).toBe(want);
    expect(() => parsePublicKey(Buffer.alloc(31).toString('base64'))).toThrow();
    expect(() => parsePublicKey(Buffer.concat([Buffer.alloc(12), der.subarray(12)]).toString('base64'))).toThrow();
  });
});

describe('config', () => {
  const base = { data_dir: 'data', aud: 'folio-messenger:x', ticket_public_keys: [{ kid: 'k1', key: 'A'.repeat(43) }] };
  it('applies defaults and resolves paths', () => {
    const d = tmp();
    const c = resolveConfig({ ...base, proxy_secret_file: null }, d);
    expect(c.listen).toEqual({ host: '127.0.0.1', port: 8787 });
    expect(c.paths.db).toBe(join(d, 'data', 'db', 'messenger.db'));
    expect(c.paths.backupLock).toBe(join(d, 'data', 'backups', 'backup.lock'));
    expect(c.proxySecret).toBeNull();
  });
  it('reads the proxy secret through the injected reader', () => {
    const c = resolveConfig({ ...base, proxy_secret_file: 'secret' }, tmp(), () => '  s3cr3t-value-long-enough-0123456789\n');
    expect(c.proxySecret).toBe('s3cr3t-value-long-enough-0123456789');
  });
  it('loadConfigFile: 프록시 비밀이 필요 없는 하위 명령은 그 파일을 열지 않는다(백업 서비스 계정은 읽지 못한다)', () => {
    const d = tmp();
    const p = join(d, 'config.json');
    writeFileSync(p, JSON.stringify({ ...base, proxy_secret_file: join(d, 'no-such-secret') }));
    expect(() => loadConfigFile(p)).toThrow(/ENOENT/);
    const c = loadConfigFile(p, { proxySecret: false });
    expect(c.proxySecret).toBeNull();
    expect(c.paths.db).toBe(join(d, 'data', 'db', 'messenger.db'));
  });
  it('refuses bad shapes', () => {
    const ok = { ...base, proxy_secret_file: null };
    expect(ConfigSchema.safeParse(ok).success).toBe(true);
    expect(ConfigSchema.safeParse({ ...ok, ticket_public_keys: [] }).success).toBe(false);
    expect(ConfigSchema.safeParse({ ...ok, reverify_hours: 9 }).success).toBe(false);
    expect(ConfigSchema.safeParse({ ...ok, backup: { public_key: 'age1notakey' } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ ...ok, backup: { daily_at: '25:00' } }).success).toBe(false);
  });
  it('reads the config.json the installer writes (unknown keys ignored)', () => {
    const d = tmp();
    const installer = {
      schema: 1, public_ip: '203.0.113.10', external_port: 8443, server_port: 8443, lan_ip: null, internal_port: 8787,
      data_dir: join(d, 'Data'), cloud_dir: join(d, 'My Drive', 'Folio 백업'), tls_mode: 'pinned',
      ticket: { aud: 'folio-messenger:ws', public_keys: [{ kid: 'k1', alg: 'Ed25519', key: 'A'.repeat(43) }] },
      backup: { public_key: 'age1' + 'q'.repeat(58), daily_at: '03:30', local_keep: 24 },
      limits: { storage_max_gb: 50, files_total_bytes: 53687091200 },
      reverify_hours: 2, workspace: 'ws', release_repo: 'FREVIQ-Studio/PlanningTool', install_root: d,
      proxy_secret_file: join(d, 'proxy-secret'), log_dir: join(d, 'logs', 'messenger'), backup_log_dir: join(d, 'logs', 'backup'),
      caddy_data_dir: join(d, 'caddy', 'data'), listen: { host: '127.0.0.1', port: 8787 }, aud: 'folio-messenger:ws',
      ticket_public_keys: [{ kid: 'k1', key: 'A'.repeat(43) }], workspace_name: 'ws', created_at: 'x', updated_at: 'y',
    };
    const c = resolveConfig(installer, d, () => 'p'.repeat(32));
    expect(c.limits.files_total_bytes).toBe(53687091200);
    expect(c.backup).toMatchObject({ daily_at: '03:30', local_keep: 24 });
    expect(c.paths.cloudRoot).toBe(join(d, 'My Drive', 'Folio 백업', 'FolioMessenger'));
    expect(c.paths.backupLogs).toBe(join(d, 'logs', 'backup'));
    expect(c.paths.runNow).toBe(join(d, 'Data', 'backups', 'run-now.json'));
    expect(c.paths.status).toBe(join(d, 'Data', 'run', 'status.json'));
  });
});

describe('ratelimit', () => {
  it('fixed window and token bucket', () => {
    let t = 0;
    const clock = { now: () => t };
    const w = new FixedWindow(2, 1000, clock);
    expect([w.hit('a'), w.hit('a'), w.hit('a')]).toEqual([null, null, 1000]);
    t = 1000;
    expect(w.hit('a')).toBeNull();
    const b = new TokenBucket(1, 2, clock);
    expect(b.take('x')).toBeNull();
    expect(b.take('x')).toBeNull();
    expect(b.take('x')).toBe(t + 1000);
    t += 1000;
    expect(b.take('x')).toBeNull();
  });
  it('auth failure guard blocks after 20 failures', () => {
    let t = 0;
    const g = new AuthFailureGuard({ now: () => t });
    for (let i = 0; i < 20; i++) g.fail('ip');
    expect(g.blockedUntil('ip')).toBeNull();
    g.fail('ip');
    expect(g.blockedUntil('ip')).toBe(15 * 60_000);
    t = 15 * 60_000;
    expect(g.blockedUntil('ip')).toBeNull();
  });
});

describe('db and maintenance', () => {
  it('v3 turns existing public channels into invites, but not for people who left', () => {
    const d = tmp();
    const db = new Db(join(d, 'v2.db'));
    try {
      db.tx(() => {
        db.exec('create table schema_migrations (version integer primary key, name text not null, applied_at integer not null)');
        for (const m of MIGRATIONS.filter((x) => x.version <= 2)) {
          db.exec(m.sql);
          db.run('insert into schema_migrations (version, name, applied_at) values (?, ?, 0)', m.version, m.name);
        }
        db.run("insert into workspace (id, name, instance_epoch, created_at) values (1, 'ws', 'ep', 0)");
        for (const u of ['u1', 'u2']) {
          db.run("insert into users (id, display_name, role, status, updated_at) values (?, ?, 'editor', 'active', 0)", u, u);
        }
        db.run("insert into channels (id, kind, name, name_key, topic, created_by, created_at, is_default) values (1, 'public', '일반', '일반', '', null, 0, 1)");
        db.run("insert into channels (id, kind, name, name_key, topic, created_by, created_at) values (2, 'public', '기획', '기획', '', 'u1', 0)");
        db.run("insert into channels (id, kind, name, name_key, topic, created_by, created_at) values (3, 'private', '비밀', '비밀', '', 'u1', 0)");
        db.run("insert into events (channel_id, target_user_id, type, data, created_at) values (2, 'u2', 'member.left', '{}', 5)");
      });
      expect(migrate(db, 'ws')).toEqual({ from: 2, to: LATEST });
      expect(db.all('select id, invite_all from channels order by id')).toEqual([{ id: 1, invite_all: 0 }, { id: 2, invite_all: 1 }, { id: 3, invite_all: 0 }]);
      expect(db.all('select channel_id, user_id, state from channel_invites')).toEqual([{ channel_id: 2, user_id: 'u2', state: 'declined' }]);
    } finally {
      db.close();
    }
  });

  it('migrates once and refuses a newer schema', () => {
    const d = tmp();
    const db = openDb(join(d, 'm.db'), 'ws');
    expect(schemaVersion(db)).toBe(LATEST);
    expect(migrate(db, 'ws')).toEqual({ from: LATEST, to: LATEST });
    db.run('insert into schema_migrations (version, name, applied_at) values (99, ?, 0)', 'future');
    try {
      expect(() => migrate(db, 'ws')).toThrow(/99/);
    } finally {
      db.close();
    }
  });

  it('snapshot, integrity and prepare-restore', async () => {
    const s = await TestServer.start();
    try {
      const { token } = await s.login(U.editor);
      const ch = (await s.call('channelCreate', { token, body: { kind: 'public', name: '백업' } })).body.channel.id;
      await s.call('messageSend', { token, params: { channel_id: ch }, body: { body: '스냅샷 전 글' } });
      const out = tmp();
      const info = await snapshot(s.ctx.db, out, Date.UTC(2026, 11, 11, 3, 0, 0));
      expect(info.dir).toBe(join(out, '20261211-030000Z'));
      expect(existsSync(join(info.dir, 'snapshot.json'))).toBe(true);
      expect(JSON.parse(readFileSync(join(info.dir, 'snapshot.json'), 'utf8')).schema_version).toBe(LATEST);
      expect(integrity(info.db)).toMatchObject({ ok: true, integrity: 'ok', fts: 'ok', foreign_keys: 0 });

      const oldEpoch = s.ctx.db.get<{ instance_epoch: string }>('select instance_epoch from workspace')!.instance_epoch;
      const r = prepareRestore(info.db);
      expect(r.sessions_cleared).toBeGreaterThan(0);
      expect(r.epoch).not.toBe(oldEpoch);
      const restored = new Db(info.db);
      expect(restored.get<{ n: number }>('select count(*) as n from sessions')!.n).toBe(0);
      expect(restored.get<{ n: number }>('select count(*) as n from messages')!.n).toBeGreaterThan(0);
      expect(restored.get<{ last_dir_issued_at: number | null }>('select last_dir_issued_at from workspace')!.last_dir_issued_at).not.toBeNull();
      restored.close();

      for (const h of [4, 5, 6]) await snapshot(s.ctx.db, out, Date.UTC(2026, 11, 11, h));
      expect(pruneSnapshots(out, 2)).toBe(2);
      expect(stamp(0)).toBe('19700101-000000Z');
    } finally {
      await s.stop();
    }
  });

  it('cleanup removes stale unattached files and skips during a backup', async () => {
    const s = await TestServer.start();
    try {
      const { token } = await s.login(U.editor);
      const data = Buffer.from('orphan');
      const up = await s.upload(token, data, 'o.txt', 'text/plain');
      expect(up.status).toBe(200);
      const { cleanup } = await import('../src/ops/maintenance');
      expect(cleanup(s.ctx)).toMatchObject({ skipped: false, files_deleted: 0 });
      s.clock.advance(25 * 3600_000);
      const lock = s.ctx.config.paths.backupLock;
      mkdirSync(join(lock, '..'), { recursive: true });
      writeFileSync(lock, 'x');
      expect(cleanup(s.ctx).skipped).toBe(true);
      const old = new Date(Date.now() - 7 * 3600_000);
      utimesSync(lock, old, old);
      expect(cleanup(s.ctx)).toMatchObject({ skipped: false, files_deleted: 1, blobs_deleted: 1 });
      expect(s.ctx.db.get<{ n: number }>('select count(*) as n from files')!.n).toBe(0);
    } finally {
      await s.stop();
    }
  });
});

describe('parent watchdog', () => {
  it('fires when the parent is gone', async () => {
    const { watchParent } = await import('../src/ops/parent');
    let alive = true;
    let gone = 0;
    const t = watchParent(process.ppid, () => gone++, 10, () => alive);
    await new Promise((r) => setTimeout(r, 40));
    expect(gone).toBe(0);
    alive = false;
    await new Promise((r) => setTimeout(r, 40));
    expect(gone).toBe(1);
    clearInterval(t);
  });
});
