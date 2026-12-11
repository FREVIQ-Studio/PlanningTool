// SQLite (설계 6.1): WAL, synchronous=FULL, 외래 키, 잠금 대기 5초.
// 모든 질의는 한 스레드에서 동기로 돈다(설계 3.2). 쓰기는 BEGIN IMMEDIATE 트랜잭션 하나로 묶는다.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { MIGRATIONS } from './migrations';

export type Row = Record<string, SQLInputValue>;

export class Db {
  readonly raw: DatabaseSync;
  private depth = 0;
  private readonly stmts = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  /** 커밋 뒤에 돌릴 일(이벤트 전달 등). 롤백되면 버린다 */
  private afterCommit: (() => void)[] = [];

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.raw = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: 5000 });
    this.raw.exec('pragma journal_mode = wal');
    this.raw.exec('pragma synchronous = full');
    this.raw.exec('pragma foreign_keys = on');
    this.raw.exec('pragma busy_timeout = 5000');
  }

  private stmt(sql: string) {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.stmt(sql).get(...params) as T | undefined;
  }
  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.stmt(sql).all(...params) as T[];
  }
  run(sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
    const r = this.stmt(sql).run(...params);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }
  exec(sql: string): void {
    this.raw.exec(sql);
  }

  /** 쓰기 트랜잭션. 안에서 다시 부르면 바깥 트랜잭션에 합쳐진다 */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    this.raw.exec('begin immediate');
    this.depth = 1;
    try {
      const out = fn();
      this.raw.exec('commit');
      this.depth = 0;
      const jobs = this.afterCommit;
      this.afterCommit = [];
      for (const j of jobs) j();
      return out;
    } catch (e) {
      this.depth = 0;
      this.afterCommit = [];
      try {
        this.raw.exec('rollback');
      } catch {
        /* 이미 끝남 */
      }
      throw e;
    }
  }

  /** 읽기 트랜잭션 하나(설계 7.5 /v1/sync) */
  read<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.raw.exec('begin');
    this.depth = 1;
    try {
      return fn();
    } finally {
      this.depth = 0;
      this.raw.exec('commit');
    }
  }

  onCommit(fn: () => void): void {
    if (this.depth === 0) fn();
    else this.afterCommit.push(fn);
  }

  get inTx(): boolean {
    return this.depth > 0;
  }

  close(): void {
    try {
      this.raw.exec('pragma wal_checkpoint(truncate)');
    } catch {
      /* 닫기는 계속 */
    }
    this.raw.close();
  }
}

export function schemaVersion(db: Db): number {
  db.exec('create table if not exists schema_migrations (version integer primary key, name text not null, applied_at integer not null)');
  return db.get<{ v: number | null }>('select max(version) as v from schema_migrations')?.v ?? 0;
}

/** 앞으로만 간다. 서버보다 새 스키마면 시작하지 않는다(되돌리기 뒤 옛 실행 파일 방지) */
export function migrate(db: Db, workspaceName: string, now = Date.now()): { from: number; to: number } {
  const from = schemaVersion(db);
  const latest = MIGRATIONS[MIGRATIONS.length - 1]!.version;
  if (from > latest) throw new Error(`DB 스키마(${from})가 이 서버(${latest})보다 새롭습니다. 더 새 서버로 실행하세요.`);
  if (from === latest) return { from, to: latest };
  db.tx(() => {
    for (const m of MIGRATIONS) {
      if (m.version <= from) continue;
      db.exec(m.sql);
      db.run('insert into schema_migrations (version, name, applied_at) values (?, ?, ?)', m.version, m.name, now);
    }
    if (!db.get('select 1 from workspace where id = 1')) {
      db.run('insert into workspace (id, name, instance_epoch, created_at) values (1, ?, ?, ?)', workspaceName, newEpoch(), now);
    }
  });
  return { from, to: latest };
}

export function newEpoch(): string {
  return randomUUID();
}

export function openDb(path: string, workspaceName: string): Db {
  const db = new Db(path);
  migrate(db, workspaceName);
  return db;
}
