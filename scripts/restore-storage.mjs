// 첨부 복구 (DESIGN 11.5 4단계). restore-db.mjs로 DB를 복구한 새 프로젝트에 첨부 파일을 같은 경로로 올린다.
//
//   node scripts/restore-storage.mjs <백업 폴더>
//
// - 복구 대상 프로젝트의 URL·publishable 키(VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY)와
//   작성자 이상 복구 전용 계정(RESTORE_USER_EMAIL / RESTORE_USER_PASSWORD)으로 업로드한다. service 키는 쓰지 않는다.
// - manifest의 sha256과 미러 파일을 대조한 뒤 올린다. 이미 있는 파일은 건너뛴다(덮어쓰기 정책 없음).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from './lib/env.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const dir = process.argv[2];
const fail = (m) => { console.error(`첨부 복구 실패: ${m}`); process.exit(1); };
if (!dir) fail('백업 폴더를 지정하세요.');
for (const k of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'RESTORE_USER_EMAIL', 'RESTORE_USER_PASSWORD']) if (!env[k]) fail(`${k}가 없습니다.`);

const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
if (manifest.attachments_skipped) fail('이 백업에는 첨부 목록이 없습니다 (백업 계정 없이 실행됨).');
const mirror = join(dir, '..', 'attachments');
const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
const { error } = await sb.auth.signInWithPassword({ email: env.RESTORE_USER_EMAIL, password: env.RESTORE_USER_PASSWORD });
if (error) fail(`복구 계정 로그인 실패 (${error.message})`);

let up = 0, skip = 0, bad = 0;
for (const a of manifest.attachments) {
  const p = join(mirror, a.id);
  if (!existsSync(p)) { console.error(`✗ 미러에 없음: ${a.id}`); bad++; continue; }
  const buf = readFileSync(p);
  if (createHash('sha256').update(buf).digest('hex') !== a.sha256) { console.error(`✗ 해시 불일치: ${a.id}`); bad++; continue; }
  const ext = a.storage_path.split('.').pop();
  const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' }[ext];
  const { error: e } = await sb.storage.from('attachments').upload(a.storage_path, buf, { contentType: mime, upsert: false });
  if (e && /exists|Duplicate/i.test(e.message)) { skip++; continue; }
  if (e) { console.error(`✗ 업로드 실패: ${a.storage_path} (${e.message})`); bad++; continue; }
  up++;
}
await sb.auth.signOut();
console.log(`첨부 복구: 올림 ${up}, 이미 있음 ${skip}, 실패 ${bad}`);
if (bad) process.exit(1);
