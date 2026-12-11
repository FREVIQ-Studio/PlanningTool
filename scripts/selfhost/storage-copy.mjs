// 첨부 복사: 원본 Supabase Storage → 자체 호스팅 Storage. 원본은 백업 계정 로그인으로 읽기만 한다(일일 백업과 같은 방식).
// 파일은 메모리에서만 다루고 디스크에 쓰지 않는다. 올린 뒤 대상에서 다시 받아 SHA-256으로 대조한다. 비밀 값은 출력하지 않는다.
// 설계: docs/design/supabase-selfhost-migration.md
//
//   node scripts/selfhost/storage-copy.mjs --objects <objects.tsv> --target <https://자체 호스팅 주소> [--env-dir <.env.local 폴더>]
//   원본: env-dir의 .env.local(기본: 저장소 루트)의 VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, BACKUP_USER_EMAIL, BACKUP_USER_PASSWORD
//   대상 service 키: 환경 변수 TARGET_SERVICE_ROLE_KEY 또는 TARGET_SERVICE_ROLE_KEY_FILE(파일 경로)
//   objects.tsv: dump.sh가 만든 목록(bucket \t name \t mimetype \t size)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from '../lib/env.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const env = loadEnv(arg('env-dir') ?? root);
const objectsFile = arg('objects');
const target = arg('target');
const serviceKey = process.env.TARGET_SERVICE_ROLE_KEY
  ?? (process.env.TARGET_SERVICE_ROLE_KEY_FILE ? readFileSync(process.env.TARGET_SERVICE_ROLE_KEY_FILE, 'utf8').trim() : undefined);
if (!objectsFile || !target || !serviceKey) { console.error('--objects, --target, 대상 service 키가 필요합니다.'); process.exit(2); }
for (const k of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'BACKUP_USER_EMAIL', 'BACKUP_USER_PASSWORD']) {
  if (!env[k]) { console.error(`${k}가 없습니다.`); process.exit(2); }
}
const objects = readFileSync(objectsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
  const [bucket, name, mime, size] = l.split('\t');
  return { bucket, name, mime, size: Number(size) };
});
const sha = (b) => createHash('sha256').update(b).digest('hex');
const src = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
const dst = createClient(target, serviceKey, { auth: { persistSession: false } });

const t0 = Date.now();
// 로그인은 한 번만 한다. 거절되면 다시 시도하지 않는다(계정 잠금 방지).
const { error: authError } = await src.auth.signInWithPassword({ email: env.BACKUP_USER_EMAIL, password: env.BACKUP_USER_PASSWORD });
if (authError) { console.error('원본 백업 계정 로그인 실패'); process.exit(1); }
const hashes = new Map();
const fails = [];
let bytes = 0;
const queue = [...objects];
async function worker() {
  for (let o = queue.shift(); o; o = queue.shift()) {
    try {
      const { data, error } = await src.storage.from(o.bucket).download(o.name);
      if (error) throw new Error('받기 실패');
      const buf = Buffer.from(await data.arrayBuffer());
      if (buf.length !== o.size) throw new Error(`크기 다름 ${buf.length}/${o.size}`);
      const { error: upError } = await dst.storage.from(o.bucket).upload(o.name, buf, { contentType: o.mime || 'application/octet-stream', upsert: true });
      if (upError) throw new Error(`올리기 실패: ${upError.message}`);
      hashes.set(`${o.bucket}/${o.name}`, { o, h: sha(buf) });
      bytes += buf.length;
    } catch (e) { fails.push(`${o.name}: ${e.message}`); }
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
await src.auth.signOut().catch(() => {});
const copiedAt = Date.now();
let verified = 0;
for (const { o, h } of hashes.values()) {
  const { data, error } = await dst.storage.from(o.bucket).download(o.name);
  if (!error && sha(Buffer.from(await data.arrayBuffer())) === h) verified++;
  else fails.push(`${o.name}: 대상 대조 실패`);
}
console.log(JSON.stringify({ objects: objects.length, copied: hashes.size, verified, bytes, copy_s: (copiedAt - t0) / 1000, total_s: (Date.now() - t0) / 1000, fails: fails.slice(0, 20) }, null, 1));
process.exit(fails.length || verified !== objects.length ? 1 : 0);
