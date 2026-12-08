// 원격(개발) Supabase DB에 마이그레이션 적용: supabase db push --db-url
// SUPABASE_DB_URL은 .env.local에서 읽고, 출력에서는 접속 문자열과 비밀번호를 가린다.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadEnv } from './lib/env.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const url = env.SUPABASE_DB_URL;
if (!url) {
  console.error('SUPABASE_DB_URL이 비어 있습니다. .env.local을 확인하세요 (.env.example 참고).');
  process.exit(1);
}
const secrets = [url];
try {
  const u = new URL(url);
  if (u.password) secrets.push(u.password, decodeURIComponent(u.password));
} catch { /* 형식 오류는 CLI가 알려 준다 */ }
const redact = (s) => secrets.reduce((acc, x) => (x ? acc.split(x).join('***') : acc), s);

const extra = process.argv.slice(2); // 예: --dry-run
// 셸을 거치지 않고 CLI를 직접 실행한다 (비밀번호의 특수문자가 셸에서 깨지지 않게)
const cli = join(root, 'node_modules', 'supabase', 'dist', 'supabase.js');
const child = spawn(process.execPath, [cli, 'db', 'push', `--remote=${url}`, '--yes', ...extra], { cwd: root });
child.stdout.on('data', (d) => process.stdout.write(redact(d.toString())));
child.stderr.on('data', (d) => process.stderr.write(redact(d.toString())));
child.on('close', (code) => process.exit(code ?? 1));
