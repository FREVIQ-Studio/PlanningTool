// 동시성 테스트 (DESIGN 14.2). 연결 2개로 같은 대상에 동시에 쓰기를 보내 직렬화·교착 없음을 확인한다.
//
//   npm run test:concurrency        (개발 DB, 시드 데이터 필요: npm run seed:dev)
//
// 개발 DB에 흔적을 남기지 않도록 어떤 트랜잭션도 커밋하지 않는다:
//   A가 먼저 쓰기를 실행(행·advisory 잠금 보유) → B가 같은 대상에 쓰기 → B가 기다리는지 확인
//   → A ROLLBACK → B가 교착(40P01) 없이 끝나는지 확인 → B ROLLBACK
// "A가 커밋한 뒤 B가 바뀐 상태를 다시 검사해 거부"하는 부분은 pgTAP(단일 연결 순차 실행)에서 같은 규칙으로 확인한다.
import pg from 'pg';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib/env.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
if (!env.SUPABASE_DB_URL) { console.error('SUPABASE_DB_URL이 없습니다.'); process.exit(1); }
const conn = () => new pg.Client({ connectionString: env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false }, statement_timeout: 15000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = (p) => p.then(() => 'ok', (e) => e.code ?? e.message);

const a = conn(), b = conn(), ro = conn();
await Promise.all([a.connect(), b.connect(), ro.connect()]);
const results = [];

async function scenario(name, uidA, sqlA, argsA, uidB, sqlB, argsB) {
  await a.query('begin'); await b.query('begin');
  await a.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uidA, role: 'authenticated' })]);
  await b.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uidB, role: 'authenticated' })]);
  const rA = await settle(a.query(sqlA, argsA));
  let bDone = false;
  const pB = settle(b.query(sqlB, argsB)).finally(() => { bDone = true; });
  await sleep(800);
  const waited = !bDone;
  await a.query('rollback');
  const rB = await pB;
  await b.query('rollback').catch(() => {});
  const ok = rA === 'ok' && waited && rB !== '40P01';
  results.push({ name, ok, note: `A=${rA}, B 대기=${waited ? '예' : '아니오'}, B=${rB}` });
}

try {
  const users = (await ro.query(`select id, role from public.profiles where role in ('editor','admin') and status = 'active' order by role, created_at`)).rows;
  const editors = users.filter((u) => u.role === 'editor');
  const admins = users.filter((u) => u.role === 'admin');
  if (editors.length < 2) throw new Error('활성 작성자가 2명 이상 필요합니다. npm run seed:dev 후 실행하세요.');
  const [e1, e2] = editors.map((u) => u.id);
  const doc = (await ro.query(`select id, head_rev_no from public.documents where deleted_at is null order by id limit 1`)).rows[0];
  const src = (await ro.query(`select id from public.builds where status = 'active' order by id limit 1`)).rows[0];
  const dst = (await ro.query(`select id from public.builds where status = 'planned' order by id limit 1`)).rows[0];
  const item = src && (await ro.query(`select id from public.build_items where build_id = $1 and status in ('todo','in_progress') order by id limit 1`, [src.id])).rows[0];

  await scenario('같은 기준 리비전으로 동시 저장',
    e1, `select public.save_document($1, $2, '동시성 A', 'A', null)`, [doc.id, doc.head_rev_no],
    e2, `select public.save_document($1, $2, '동시성 B', 'B', null)`, [doc.id, doc.head_rev_no]);
  await scenario('저장 중 확정',
    e1, `select public.save_document($1, $2, '동시성 A', 'A', null)`, [doc.id, doc.head_rev_no],
    e2, `select public.publish_document($1, $2, '동시성 확정')`, [doc.id, doc.head_rev_no]);
  if (item && dst) {
    await scenario('같은 항목 동시 이관',
      e1, `select public.carry_over_items($1, $2, array[$3]::bigint[], false, '동시성 A')`, [src.id, dst.id, item.id],
      e2, `select public.carry_over_items($1, $2, array[$3]::bigint[], false, '동시성 B')`, [src.id, dst.id, item.id]);
    await scenario('완료 직전 항목 추가',
      e1, `select public.create_item($1, null, '동시성 항목', 'dev', 'feature', '', null)`, [src.id],
      e2, `select public.update_item($1, '동시성', 'dev', 'feature', '', 'in_progress', null)`, [item.id]);
  }
  if (admins.length >= 1 && editors.length >= 2) {
    await scenario('관리자 작업 동시 실행 (역할 변경 두 건)',
      admins[0].id, `select public.set_user_role($1, 'viewer', '동시성 A')`, [e1],
      admins[0].id, `select public.set_user_role($1, 'viewer', '동시성 B')`, [e2]);
  }
} catch (e) {
  console.error(`실패: ${e.message}`);
  process.exitCode = 1;
} finally {
  await a.query('rollback').catch(() => {});
  await b.query('rollback').catch(() => {});
  await Promise.all([a.end(), b.end(), ro.end()]);
}
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name} — ${r.note}`);
if (results.some((r) => !r.ok)) process.exitCode = 1;
