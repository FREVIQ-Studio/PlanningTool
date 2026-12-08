import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from './lib/env.mjs';
import { backupPassword, readArchive } from './lib/backup-crypto.mjs';

const env = loadEnv(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const mimeByExt = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };

async function restore() {
  if (!process.argv[2]) throw new Error('백업 폴더를 지정하세요.');
  const archive = readArchive(resolve(process.argv[2]), await backupPassword());
  if (archive.manifest.kind === 'db_only' || archive.manifest.attachments_skipped) throw new Error('DB 전용 백업에는 복구할 첨부가 없습니다.');
  for (const name of ['VITE_SUPABASE_URL','VITE_SUPABASE_PUBLISHABLE_KEY','RESTORE_USER_EMAIL','RESTORE_USER_PASSWORD']) {
    if (!env[name]) throw new Error(`${name}가 없습니다.`);
  }
  const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email: env.RESTORE_USER_EMAIL, password: env.RESTORE_USER_PASSWORD });
  if (error) throw new Error('복구 관리자 로그인 실패');
  const bucket = sb.storage.from('attachments');
  let restored = 0;
  let failed = 0;
  try {
    for (const entry of archive.manifest.attachments) {
      try {
        const bytes = archive.attachment(entry.id);
        if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new Error('첨부 해시 불일치');
        const contentType = entry.mime ?? mimeByExt[entry.storage_path.split('.').pop()];
        const { error: uploadError } = await bucket.upload(entry.storage_path, bytes, { contentType, upsert: false });
        if (uploadError && !/exists|Duplicate/i.test(uploadError.message)) throw new Error('첨부 업로드 실패');
        const result = await sb.rpc('verify_restored_attachment', { p_path: entry.storage_path });
        if (result.error) throw new Error('관리자 복구 검증 실패');
        if (!result.data) {
          const removed = await bucket.remove([entry.storage_path]);
          throw new Error(removed.error ? '크기·MIME 불일치 및 객체 제거 실패' : '크기·MIME 불일치로 객체 제거');
        }
        restored++;
      } catch (failure) {
        failed++;
        console.error(`${entry.id}: ${failure.message}`);
      }
    }
  } finally { await sb.auth.signOut().catch(() => {}); }
  console.log(`첨부 복구: 검증 완료 ${restored}, 실패 ${failed}`);
  if (failed) process.exitCode = 1;
}
try { await restore(); } catch (error) { console.error(`첨부 복구 실패: ${error.message}`); process.exitCode = 1; }
