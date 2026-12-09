// PGlite에 Supabase 흉내 + 실제 마이그레이션을 적용해 연다. db-test(--lite), 래퍼 생성기, CLI e2e가 같이 쓴다.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const migrationsDir = join(root, 'supabase', 'migrations');

export function migrationFiles({ before } = {}) {
  return readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => !before || f < before);
}

export async function openLite({ before, pgtap = false } = {}) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const extensions = { pg_trgm };
  if (pgtap) extensions.pgtap = (await import('@electric-sql/pglite-pgtap')).pgtap;
  const db = new PGlite({ extensions });
  await db.exec(readFileSync(join(root, 'scripts', 'lite', 'supabase-stub.sql'), 'utf8'));
  for (const f of migrationFiles({ before })) {
    try {
      await db.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    } catch (e) {
      throw new Error(`마이그레이션 실패: ${f}\n${e.message}`);
    }
  }
  return db;
}
