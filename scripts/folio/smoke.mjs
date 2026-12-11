// Folio 서버 이전 점검(docs/design/folio-server-design.md 6.3의 6번): 실제 supabase-js로 옮긴 데이터를 확인한다.
//   node scripts/folio/smoke.mjs --base <FolioServer 주소> --anon-key-file <f> (--export <내보내기 폴더> | --info <파일>) [--env-dir <d>]
//   --info: export.json처럼 counts와 files가 든 JSON 파일(묶음 manifest에서 뽑은 것. 관리자 리허설이 쓴다)
// 계정: env-dir(.env.local)의 BACKUP_USER_EMAIL·BACKUP_USER_PASSWORD(열람자 백업 계정). 클라우드에서 옮겨 온 비밀번호 해시로 로그인된다.
// 출력은 단계별 결과뿐이다(비밀 값·계정 이름·파일 이름을 찍지 않는다). 하나라도 실패하면 종료 코드 1.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from '../lib/env.mjs';

const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const base = arg('base');
const keyFile = arg('anon-key-file');
const exportDir = arg('export');
const infoFile = arg('info') ?? (exportDir ? join(exportDir, 'export.json') : undefined);
if (!base || !keyFile || !infoFile) { console.error('--base, --anon-key-file, --export(또는 --info)가 필요합니다.'); process.exit(2); }
const env = loadEnv(arg('env-dir') ?? fileURLToPath(new URL('../..', import.meta.url)));
if (!env.BACKUP_USER_EMAIL || !env.BACKUP_USER_PASSWORD) { console.error('BACKUP_USER_EMAIL·BACKUP_USER_PASSWORD가 없습니다.'); process.exit(2); }
const info = JSON.parse(readFileSync(infoFile, 'utf8'));
const sb = createClient(base, readFileSync(keyFile, 'utf8').trim(), { auth: { persistSession: false, autoRefreshToken: false } });

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ step: name, ok: true, ms: Date.now() - t0, ...(detail ?? {}) });
  } catch (e) {
    results.push({ step: name, ok: false, ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 200) });
  }
}

await step('로그인(옮긴 비밀번호 해시)', async () => {
  const { error } = await sb.auth.signInWithPassword({ email: env.BACKUP_USER_EMAIL, password: env.BACKUP_USER_PASSWORD });
  if (error) throw new Error(error.message);
});
await step('내 프로필(RLS)', async () => {
  const { data: u } = await sb.auth.getUser();
  const { data, error } = await sb.from('profiles').select('id, role, status').eq('id', u.user.id).single();
  if (error) throw new Error(error.message);
  return { role: data.role, status: data.status };
});
for (const [rel, want] of [['profiles', info.counts['public.profiles']], ['builds', info.counts['public.builds']], ['documents', info.counts['public.documents']]]) {
  await step(`읽기: ${rel}`, async () => {
    const { count, error, status } = await sb.from(rel).select('id', { count: 'exact', head: true });
    if (error) throw new Error(`${status} ${error.code ?? ''} ${error.message}`);
    // 원본에 행이 있는데 하나도 안 보이면 실패(권한에 따라 일부만 보일 수 있다)
    if (want > 0 && !(count > 0)) throw new Error('행이 보이지 않습니다.');
    return { visible: count, source_rows: want ?? null };
  });
}
await step('첨부 받기·해시(앞 5개)', async () => {
  let n = 0;
  for (const f of info.files.slice(0, 5)) {
    const { data, error } = await sb.storage.from(f.bucket).download(f.name);
    if (error) throw new Error(error.message);
    const buf = Buffer.from(await data.arrayBuffer());
    if (createHash('sha256').update(buf).digest('hex') !== f.sha256) throw new Error('해시가 다릅니다.');
    n++;
  }
  return { checked: n };
});
await step('세션 갱신', async () => {
  const { error } = await sb.auth.refreshSession();
  if (error) throw new Error(error.message);
});
await step('실시간 구독', async () => {
  const status = await new Promise((resolve) => {
    const ch = sb.channel('smoke').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'change_log' }, () => {});
    const timer = setTimeout(() => resolve('TIMEOUT'), 10_000);
    ch.subscribe((s) => { if (s !== 'CLOSED') { clearTimeout(timer); resolve(s); } });
  });
  await sb.removeAllChannels();
  if (status !== 'SUBSCRIBED') throw new Error(status);
});
// 쓰기는 하지 않는다(옮긴 데이터를 바꾸지 않게). 권한 차이는 HTTP 권한 시험(PR 7)이 본다
await step('로그아웃', async () => {
  const { error } = await sb.auth.signOut();
  if (error) throw new Error(error.message);
});

const ok = results.every((r) => r.ok);
console.log(JSON.stringify({ ok, results }, null, 1));
process.exit(ok ? 0 : 1);
