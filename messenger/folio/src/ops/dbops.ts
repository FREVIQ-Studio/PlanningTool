// Folio DB 운영(설계 5, 6.1): 설치(역할 비밀번호, 마이그레이션), 백업(pg_dump), 복구(pg_restore).
// 비밀번호는 명령줄에 넣지 않는다: pg_dump·pg_restore에는 PGPASSWORD 환경 변수로만 넘긴다.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { applyBootstrap, applyMigrations } from '../db/migrate';

export const CLUSTER_PART_MARK = '-- @folio:end-of-cluster-part';
export const LOGIN_ROLES = ['postgres', 'authenticator', 'folio_server', 'folio_backup'] as const;
export type LoginRole = (typeof LOGIN_ROLES)[number];

/** 부트스트랩 중 역할·DB 단위 설정 부분(복구 때 덤프 앞에 먼저 적용) */
export function clusterPart(bootstrapSql: string): string {
  const i = bootstrapSql.indexOf(CLUSTER_PART_MARK);
  if (i < 0) throw new Error('부트스트랩에 클러스터 부분 표시가 없습니다.');
  return bootstrapSql.slice(0, i);
}

/** 같은 서버·다른 사용자/DB의 접속 주소 */
export function urlWith(base: string, o: { user?: string; password?: string; db?: string }): string {
  const u = new URL(base);
  if (o.user !== undefined) u.username = encodeURIComponent(o.user);
  if (o.password !== undefined) u.password = encodeURIComponent(o.password);
  if (o.db !== undefined) u.pathname = `/${o.db}`;
  return u.toString();
}

/** 로그인 역할 비밀번호를 정한다(슈퍼유저 연결). 값은 SQL 문자열로만 간다(명령줄·로그에 없음) */
export async function setRolePasswords(admin: pg.Client, pw: Partial<Record<LoginRole, string>>): Promise<void> {
  for (const role of LOGIN_ROLES) {
    const p = pw[role];
    if (p === undefined) continue;
    if (p.length < 24) throw new Error(`${role} 비밀번호가 너무 짧습니다.`);
    await admin.query(`alter role ${admin.escapeIdentifier(role)} with login password ${admin.escapeLiteral(p)}`);
  }
}

export async function databaseExists(admin: pg.Client, name: string): Promise<boolean> {
  return !!(await admin.query(`select 1 from pg_database where datname = $1`, [name])).rowCount;
}

export function pgArgs(url: string): { args: string[]; env: NodeJS.ProcessEnv } {
  const u = new URL(url);
  const args = ['-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username), '-d', decodeURIComponent(u.pathname.slice(1))];
  // 클라이언트 인코딩은 늘 UTF-8(Windows 콘솔 코드 페이지를 따르면 한글이 깨진다)
  const env: NodeJS.ProcessEnv = { ...process.env, PGAPPNAME: 'folio-ops', PGCONNECT_TIMEOUT: '10', PGCLIENTENCODING: 'UTF8' };
  delete env.PGPASSWORD;
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  return { args, env };
}

export function run(exe: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    p.stderr.on('data', (c: Buffer) => { if (err.length < 4000) err += c.toString('utf8'); });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve();
      // 오류 문장에서 비밀번호 모양을 지운다(접속 주소는 넘기지 않으므로 보통 없다)
      else reject(new Error(`${exe.split(/[\\/]/).pop()} 실패(${code}): ${err.replace(/password=\S+/gi, 'password=[redacted]').trim().slice(0, 800)}`));
    });
  });
}

export const tool = (pgBin: string, name: string) => {
  const p = join(pgBin, process.platform === 'win32' ? `${name}.exe` : name);
  if (!existsSync(p)) throw new Error(`${name}을(를) 찾을 수 없습니다: ${pgBin}`);
  return p;
};

/** pg_dump -Fc(백업 역할). 덤프 파일 하나를 쓴다 */
export async function dumpDb(pgBin: string, url: string, out: string): Promise<void> {
  const { args, env } = pgArgs(url);
  await run(tool(pgBin, 'pg_dump'), ['-Fc', '--no-password', '-f', out, ...args], env);
}

/**
 * 덤프에서 새 DB를 만들고(역할·DB 설정 먼저) 검사한 뒤 이름을 바꿔 넣는다. 기존 DB는 `<이름>_before_<시각>`으로 남긴다.
 * 서비스(PostgREST, FolioServer)는 멈춘 상태여야 한다. 남은 연결은 끊는다.
 */
export async function restoreDb(o: {
  pgBin: string; adminUrl: string; dump: string; bootstrapSql: string; dbName: string; now?: Date;
}): Promise<{ restored: string; previous: string | null; profiles: number; schema_version: string | null }> {
  const stamp = (o.now ?? new Date()).toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const work = `${o.dbName}_restore_${stamp}`;
  const admin = new pg.Client({ connectionString: urlWith(o.adminUrl, { db: 'postgres' }) });
  await admin.connect();
  try {
    await admin.query(`create database ${admin.escapeIdentifier(work)} template template0 encoding 'UTF8' locale 'C'`);
    try {
      const w = new pg.Client({ connectionString: urlWith(o.adminUrl, { db: work }) });
      await w.connect();
      try {
        await w.query(clusterPart(o.bootstrapSql));
      } finally {
        await w.end();
      }
      const { args, env } = pgArgs(urlWith(o.adminUrl, { db: work }));
      await run(tool(o.pgBin, 'pg_restore'), ['--exit-on-error', '--single-transaction', '--no-password', ...args, o.dump], env);
      // 되살린 DB 확인
      const c = new pg.Client({ connectionString: urlWith(o.adminUrl, { db: work }) });
      await c.connect();
      let profiles = 0;
      let version: string | null = null;
      try {
        profiles = Number((await c.query(`select count(*)::int n from public.profiles`)).rows[0].n);
        version = (await c.query(`select max(version) v from supabase_migrations.schema_migrations`)).rows[0].v ?? null;
      } finally {
        await c.end();
      }
      // 바꿔 넣기
      let previous: string | null = null;
      if (await databaseExists(admin, o.dbName)) {
        previous = `${o.dbName}_before_${stamp}`;
        await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`, [o.dbName]);
        await admin.query(`alter database ${admin.escapeIdentifier(o.dbName)} rename to ${admin.escapeIdentifier(previous)}`);
      }
      await admin.query(`alter database ${admin.escapeIdentifier(work)} rename to ${admin.escapeIdentifier(o.dbName)}`);
      return { restored: o.dbName, previous, profiles, schema_version: version };
    } catch (e) {
      await admin.query(`drop database if exists ${admin.escapeIdentifier(work)} with (force)`).catch(() => {});
      throw e;
    }
  } finally {
    await admin.end();
  }
}

/** DB가 없으면 만들고 부트스트랩(역할·스키마, 여러 번 해도 같다)을 적용한다(슈퍼유저). 새로 만들었으면 true */
export async function bootstrapDb(o: { adminUrl: string; bootstrapSql: string; dbName: string }): Promise<boolean> {
  const root = new pg.Client({ connectionString: urlWith(o.adminUrl, { db: 'postgres' }) });
  await root.connect();
  let created = false;
  try {
    if (!(await databaseExists(root, o.dbName))) {
      await root.query(`create database ${root.escapeIdentifier(o.dbName)} template template0 encoding 'UTF8' locale 'C'`);
      created = true;
    }
  } finally {
    await root.end();
  }
  const admin = new pg.Client({ connectionString: urlWith(o.adminUrl, { db: o.dbName }) });
  await admin.connect();
  try {
    await applyBootstrap(admin, o.bootstrapSql);
  } finally {
    await admin.end();
  }
  return created;
}

/** 설치·업데이트: 부트스트랩(슈퍼유저) → 마이그레이션(postgres) */
export async function migrateDb(o: { adminUrl: string; ownerUrl: string; bootstrapSql: string; migrationsDir: string; dbName: string }): Promise<{ applied: string[]; skipped: number; created: boolean }> {
  const created = await bootstrapDb(o);
  const owner = new pg.Client({ connectionString: urlWith(o.ownerUrl, { db: o.dbName }) });
  await owner.connect();
  try {
    const r = await applyMigrations(owner, o.migrationsDir);
    return { ...r, created };
  } finally {
    await owner.end();
  }
}
