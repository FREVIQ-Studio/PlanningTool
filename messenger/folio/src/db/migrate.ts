// Folio 서버 DB 준비: 부트스트랩(슈퍼유저) → 저장소 마이그레이션(postgres 역할). 설계 4.1
// 설치기·업데이트(`folio-server db migrate`)와 시험(scripts/db-test.mjs --native)이 같이 쓴다.
// 이 파일은 다른 상대 모듈을 불러오지 않는다(Node 타입 제거로 바로 import할 수 있게).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';

type Client = Pick<pg.Client, 'query'>;

export const BOOTSTRAP_SQL = new URL('../../db/bootstrap.sql', import.meta.url);

/**
 * 슈퍼유저 연결로 부트스트랩을 적용한다. 다시 실행해도 안전하다.
 * 한 번의 질의(암묵 트랜잭션)라 실패하면 통째로 되돌아간다. 역할은 클러스터 전체 객체라서
 * 다른 DB의 부트스트랩과 겹치면 "tuple concurrently updated"가 날 수 있어 몇 번 다시 한다.
 */
export async function applyBootstrap(admin: Client, sql: string = readFileSync(BOOTSTRAP_SQL, 'utf8')): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await admin.query(sql);
      return;
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      if (attempt >= 5 || !/tuple concurrently (updated|deleted)/.test(m)) throw e;
      await new Promise((r) => setTimeout(r, 100 * attempt + Math.floor(Math.random() * 100)));
    }
  }
}

export interface MigrationFile { version: string; name: string; file: string }

/** `<버전>_<이름>.sql` 목록(버전 순) */
export function listMigrations(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => /^\d{14}_[a-z0-9_]+\.sql$/i.test(f))
    .sort()
    .map((f) => {
      const i = f.indexOf('_');
      return { version: f.slice(0, i), name: f.slice(i + 1, -4), file: join(dir, f) };
    });
}

export interface MigrateResult { applied: string[]; skipped: number }

/**
 * 아직 적용하지 않은 마이그레이션을 버전 순으로 하나씩 적용한다. 파일마다 한 트랜잭션이다.
 * 실패하면 그 파일은 되돌리고 오류를 던진다(앞서 적용한 파일은 남는다. 업데이트는 그 전에 백업한다).
 * owner는 앱 객체 주인인 postgres 역할 연결이어야 한다(클라우드와 같은 권한 조건).
 */
export async function applyMigrations(owner: Client, dir: string, opts: { until?: string } = {}): Promise<MigrateResult> {
  const done = new Set(
    (await owner.query<{ version: string }>('select version from supabase_migrations.schema_migrations')).rows.map((r) => r.version),
  );
  const applied: string[] = [];
  let skipped = 0;
  for (const m of listMigrations(dir)) {
    if (opts.until && m.version > opts.until) break;
    if (done.has(m.version)) { skipped++; continue; }
    const sql = readFileSync(m.file, 'utf8');
    await owner.query('begin');
    try {
      await owner.query(sql);
      await owner.query(
        'insert into supabase_migrations.schema_migrations (version, name, created_by) values ($1, $2, $3)',
        [m.version, m.name, 'folio-server'],
      );
      await owner.query('commit');
    } catch (e) {
      await owner.query('rollback').catch(() => {});
      const err = e as Error & { position?: string };
      throw new Error(`마이그레이션 실패: ${m.version}_${m.name}: ${err.message}`, { cause: e });
    }
    applied.push(m.version);
  }
  return { applied, skipped };
}
