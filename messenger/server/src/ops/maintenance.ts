// 운영 작업 (설계 12.5, 12.6, 6.5 정리): 로컬 스냅샷, 야간 정리, 무결성 검사, 복구 준비.
// 백업 서비스(FolioMessengerBackup)는 snapshot·integrity를 쓰고, 복구 절차는 prepareRestore를 쓴다.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import type { AppContext } from '../context';
import { Db, newEpoch } from '../db/db';
import { filesBytes, storagePath } from '../services/files';
import { SERVER_VERSION } from '../version';

const pad = (n: number) => String(n).padStart(2, '0');
export function stamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

export interface SnapshotInfo {
  dir: string;
  db: string;
  created_at: string;
  schema_version: number;
  epoch: string;
  file_rows: number;
  max_event_id: number;
}

/**
 * SQLite 온라인 백업으로 스냅샷 하나를 만든다: <out>\<시각>\messenger.db + snapshot.json.
 * 다 만든 뒤에 이름을 바꿔 내놓으므로 반쯤 만든 스냅샷이 보이지 않는다.
 */
export async function snapshot(db: Db, outRoot: string, now = Date.now()): Promise<SnapshotInfo> {
  mkdirSync(outRoot, { recursive: true });
  const name = stamp(now);
  const partial = join(outRoot, `.${name}.partial`);
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  const dbFile = join(partial, 'messenger.db');
  await backup(db.raw, dbFile);
  const check = new DatabaseSync(dbFile, { readOnly: true });
  let info: Omit<SnapshotInfo, 'dir' | 'db'>;
  try {
    info = {
      created_at: new Date(now).toISOString(),
      schema_version: (check.prepare('select max(version) as v from schema_migrations').get() as { v: number }).v,
      epoch: (check.prepare('select instance_epoch as e from workspace where id = 1').get() as { e: string }).e,
      file_rows: (check.prepare('select count(*) as n from files').get() as { n: number }).n,
      max_event_id: ((check.prepare('select max(id) as m from events').get() as { m: number | null }).m ?? 0),
    };
  } finally {
    check.close();
  }
  writeFileSync(join(partial, 'snapshot.json'), JSON.stringify(info, null, 2));
  const final = join(outRoot, name);
  rmSync(final, { recursive: true, force: true });
  renameSync(partial, final);
  return { dir: final, db: join(final, 'messenger.db'), ...info };
}

export function pruneSnapshots(outRoot: string, keep: number): number {
  if (!existsSync(outRoot)) return 0;
  const dirs = readdirSync(outRoot).filter((n) => /^\d{8}-\d{6}Z$/.test(n)).sort();
  let removed = 0;
  for (const d of dirs.slice(0, Math.max(0, dirs.length - keep))) {
    rmSync(join(outRoot, d), { recursive: true, force: true });
    removed++;
  }
  return removed;
}

export interface IntegrityResult {
  ok: boolean;
  integrity: string;
  fts: string;
  foreign_keys: number;
}

/** integrity_check + FTS 색인 검사 + 외래 키 검사 */
export function integrity(path: string): IntegrityResult {
  const d = new DatabaseSync(path, { readOnly: false });
  try {
    const rows = d.prepare('pragma integrity_check').all() as { integrity_check: string }[];
    const integ = rows.map((r) => r.integrity_check).join('; ');
    let fts = 'ok';
    try {
      d.exec("insert into message_fts(message_fts, rank) values('integrity-check', 0)");
    } catch (e) {
      fts = e instanceof Error ? e.message : 'failed';
    }
    const fk = (d.prepare('pragma foreign_key_check').all() as unknown[]).length;
    return { ok: integ === 'ok' && fts === 'ok' && fk === 0, integrity: integ, fts, foreign_keys: fk };
  } finally {
    d.close();
  }
}

/**
 * 복구 준비(설계 12.6 6·7단계): 풀어 둔 DB에서 sessions·used_tickets를 비우고 instance_epoch를 새로 만든다.
 * 마지막 명부 시각은 그대로 둔다(오래된 명부를 받지 않기 위해). 서비스가 멈춘 상태에서 부른다.
 */
export function prepareRestore(path: string): { epoch: string; sessions_cleared: number } {
  const d = new Db(path);
  try {
    let cleared = 0;
    const epoch = newEpoch();
    d.tx(() => {
      cleared = d.run('delete from sessions').changes;
      d.run('delete from used_tickets');
      d.run('delete from receipts');
      d.run('update workspace set instance_epoch = ? where id = 1', epoch);
      d.run("insert into audit_log (actor, action, target, route, created_at) values (null, 'restore.prepare', null, 'ops', ?)", Date.now());
    });
    return { epoch, sessions_cleared: cleared };
  } finally {
    d.close();
  }
}

function backupRunning(ctx: AppContext): boolean {
  const p = ctx.config.paths.backupLock;
  try {
    const st = statSync(p);
    // 6시간 넘은 잠금은 남은 찌꺼기로 본다
    return Date.now() - st.mtimeMs < 6 * 3600_000;
  } catch {
    return false;
  }
}

/**
 * 야간 정리: 24시간 넘게 붙지 않은 파일·삭제된 메시지의 파일 행을 지우고, 어떤 행도 가리키지 않는 내용만 지운다.
 * 보관 기한이 지난 events(30일)·receipts(7일)·used_tickets·오래된 세션도 지운다. 백업 중에는 돌지 않는다.
 */
export function cleanup(ctx: AppContext): { skipped: boolean; files_deleted: number; blobs_deleted: number } {
  const { db } = ctx;
  if (backupRunning(ctx)) return { skipped: true, files_deleted: 0, blobs_deleted: 0 };
  const now = ctx.clock.now();
  let shas: string[] = [];
  let filesDeleted = 0;
  db.tx(() => {
    const doomed = db.all<{ id: string; sha256: string }>(
      'select id, sha256 from files where (message_id is null and created_at < ?) or detached_at is not null', now - 86400_000);
    for (const f of doomed) {
      db.run('update files set message_id = null where id = ?', f.id);
      db.run('delete from files where id = ?', f.id);
    }
    filesDeleted = doomed.length;
    shas = [...new Set(doomed.map((f) => f.sha256))].filter((s) => !db.get('select 1 from files where sha256 = ?', s));
    db.run('delete from events where created_at < ?', now - 30 * 86400_000);
    db.run('delete from receipts where created_at < ?', now - 7 * 86400_000);
    db.run('delete from used_tickets where exp < ?', Math.floor(now / 1000) - 600);
    db.run('delete from sessions where revoked_at is not null and revoked_at < ?', now - 30 * 86400_000);
    db.run('update sessions set revoked_at = ? where revoked_at is null and last_used_at < ?', now, now - 7 * 86400_000);
  });
  let blobs = 0;
  for (const s of shas) {
    try {
      unlinkSync(storagePath(ctx.config.paths.files, s));
      blobs++;
    } catch {
      /* 이미 없음 */
    }
  }
  // tmp\에 남은 하루 넘은 조각
  try {
    for (const n of readdirSync(ctx.config.paths.tmp)) {
      const p = join(ctx.config.paths.tmp, n);
      if (now - statSync(p).mtimeMs > 86400_000) unlinkSync(p);
    }
  } catch {
    /* tmp 없음 */
  }
  return { skipped: false, files_deleted: filesDeleted, blobs_deleted: blobs };
}

/** <data>\run\status.json: {connections, db_bytes, files_bytes, version, updated_at}. 원자적으로 쓴다 */
export function writeStatus(ctx: AppContext): void {
  try {
    let db = 0;
    for (const suf of ['', '-wal', '-shm']) {
      try {
        db += statSync(ctx.config.paths.db + suf).size;
      } catch {
        /* 없음 */
      }
    }
    const p = ctx.config.paths.status;
    mkdirSync(join(p, '..'), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({
      connections: ctx.sink.stats().authed, db_bytes: db, files_bytes: filesBytes(ctx), version: SERVER_VERSION,
      updated_at: new Date(ctx.clock.now()).toISOString(),
    }));
    renameSync(tmp, p);
  } catch (e) {
    ctx.log.warn('status.write_failed', { err: e instanceof Error ? e.message : 'unknown' });
  }
}

/** 매시간 스냅샷과 매일 정리를 거는 타이머. 끄는 함수를 돌려준다 */
export function scheduleJobs(ctx: AppContext): () => void {
  const timers: NodeJS.Timeout[] = [];
  let running = false;
  const hourly = async () => {
    if (running) return;
    running = true;
    try {
      if (ctx.config.hourly_snapshot) {
        const s = await snapshot(ctx.db, ctx.config.paths.backupsLocal, ctx.clock.now());
        pruneSnapshots(ctx.config.paths.backupsLocal, ctx.config.backup.local_keep ?? ctx.config.snapshot_keep);
        ctx.log.info('snapshot.ok', { dir: s.dir.split(/[\\/]/).pop(), events: s.max_event_id });
      }
      if (new Date(ctx.clock.now()).getHours() === ctx.config.cleanup_hour) {
        const r = cleanup(ctx);
        ctx.log.info('cleanup', { skipped: r.skipped, files: r.files_deleted, blobs: r.blobs_deleted });
      }
      ctx.log.prune();
      ctx.limiter.sweep();
    } catch (e) {
      ctx.log.error('jobs.failed', { err: e instanceof Error ? e.message : 'unknown' });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void hourly(), 60_000);
  first.unref();
  const every = setInterval(() => void hourly(), 3600_000);
  every.unref();
  const sweep = setInterval(() => ctx.limiter.sweep(), 5 * 60_000);
  sweep.unref();
  // messenger.bat status가 읽는 상태 파일(설치 계약). 실패해도 서버는 계속 돈다
  const status = setInterval(() => writeStatus(ctx), 30_000);
  status.unref();
  writeStatus(ctx);
  timers.push(first, every, sweep, status);
  return () => timers.forEach((t) => clearTimeout(t));
}
