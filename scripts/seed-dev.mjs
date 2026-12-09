// 로컬 Supabase(npx supabase start)에 시드 계정·예시 데이터를 넣는다.
// 원격 프로젝트(개발 프로젝트 = 팀 서버, 운영)는 거부한다. SUPABASE_DB_URL과 VITE_SUPABASE_URL이 모두 로컬이어야 한다.
//
//   npm run seed:dev
//
// - 계정은 auth.users에 직접 만든다(이메일 확인 완료 상태). 확인 메일을 보내지 않는다.
//   가입 트리거·가입 코드 검사는 실제 가입과 똑같이 탄다.
// - 예시 데이터는 모두 실제 RPC로 만든다(권한·이력·버전 규칙을 그대로 거침).
// - 비밀번호는 .env.local의 DEV_SEED_PASSWORD, 가입 코드는 DEV_SIGNUP_CODE. 값은 출력하지 않는다.
// - 이미 빌드나 기획서가 있으면 아무것도 하지 않는다 (예시 데이터를 두 번 넣지 않게).
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadEnv } from './lib/env.mjs';
import { seedTargetError } from './lib/seed-target.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root);
const targetError = seedTargetError(env);
if (targetError) {
  console.error(`seed:dev 거부: ${targetError}`);
  process.exit(1);
}
for (const k of ['SUPABASE_DB_URL', 'DEV_SEED_PASSWORD', 'DEV_SIGNUP_CODE', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']) {
  if (!env[k]) {
    console.error(`${k}이(가) 비어 있습니다. .env.local을 확인하세요.`);
    process.exit(1);
  }
}
if (env.DEV_SEED_PASSWORD.length < 8) {
  console.error('DEV_SEED_PASSWORD는 8자 이상이어야 합니다.');
  process.exit(1);
}

export const SEED_USERS = [
  { key: 'admin', email: 'admin@planningtool.test', name: '관리자', role: 'admin', discipline: 'planning' },
  { key: 'plan', email: 'planner@planningtool.test', name: '김기획', role: 'editor', discipline: 'planning' },
  { key: 'dev', email: 'dev@planningtool.test', name: '이개발', role: 'editor', discipline: 'dev' },
  { key: 'art', email: 'art@planningtool.test', name: '박아트', role: 'editor', discipline: 'art3d' },
  { key: 'view', email: 'viewer@planningtool.test', name: '최열람', role: 'viewer', discipline: 'dev' },
  { key: 'wait', email: 'pending@planningtool.test', name: '정대기', role: null, discipline: 'art3d' },
];

// 로컬 Supabase는 TLS 없이 접속한다(대상이 로컬인지 위에서 확인했다).
const db = new pg.Client({ connectionString: env.SUPABASE_DB_URL });
try { await db.connect(); } catch (error) {
  console.error(`로컬 DB 연결 실패 (${error.code ?? 'UNKNOWN'}). npx supabase start로 로컬 Supabase를 먼저 켜세요.`);
  process.exit(1);
}
const uid = {};

async function q(sql, params = []) {
  return (await db.query(sql, params)).rows;
}
// 사용자 key로 RPC 실행 (request.jwt.claims를 이 트랜잭션 안에서만 설정)
async function as(key, sql, params = []) {
  await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid[key], role: 'authenticated' })]);
  const rows = await q(sql, params);
  await q(`select set_config('request.jwt.claims', '', true)`);
  const v = rows[0] && Object.values(rows[0])[0];
  return v;
}

try {
  const [{ n }] = await q(`select (select count(*) from public.builds) + (select count(*) from public.documents) as n`);
  if (Number(n) > 0) {
    console.log('이미 빌드나 기획서가 있어 시드를 건너뜁니다.');
    process.exit(0);
  }

  await q('begin');

  // ── 계정 ───────────────────────────────────────────────
  for (const u of SEED_USERS) {
    const found = await q(`select id from auth.users where email = $1`, [u.email]);
    if (found.length) {
      uid[u.key] = found[0].id;
      continue;
    }
    const [{ id }] = await q(
      `insert into auth.users (
         id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
         raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
         confirmation_token, recovery_token, email_change_token_new, email_change,
         email_change_token_current, reauthentication_token, phone_change, phone_change_token)
       values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1,
         extensions.crypt($2, extensions.gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}', $3, now(), now(), '', '', '', '', '', '', '', '')
       returning id`,
      [u.email, env.DEV_SEED_PASSWORD, { display_name: u.name, discipline: u.discipline, signup_code: env.DEV_SIGNUP_CODE }],
    );
    await q(
      `insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
       values (gen_random_uuid(), $1, $3, 'email', $2, now(), now(), now())`,
      [id, { sub: id, email: u.email, email_verified: true }, String(id)],
    );
    uid[u.key] = id;
  }

  const [{ admins }] = await q(`select count(*)::int as admins from public.profiles where role = 'admin' and status = 'active'`);
  if (admins === 0) await q(`select app.bootstrap_admin($1)`, ['admin@planningtool.test']);
  for (const u of SEED_USERS.filter((x) => x.role && x.role !== 'admin')) {
    const [{ status }] = await q(`select status from public.profiles where id = $1`, [uid[u.key]]);
    if (status === 'pending') await as('admin', `select public.approve_user($1, $2, $3)`, [uid[u.key], u.role, u.discipline]);
  }
  await as('admin', `select public.set_signup_code($1)`, [env.DEV_SIGNUP_CODE]);
  await as('admin', `select public.update_app_meta($1, $2, $3, $4)`, ['개발 팀 기획툴 (개발용)', '0.1.0', '0.1.0', '설치 파일은 팀 공유 드라이브의 PlanningTool 폴더에 있습니다.']);

  // ── 기획서 ─────────────────────────────────────────────
  const doc = async (who, parent, discipline, title, content) =>
    Number(await as(who, `select public.create_document($1, $2, $3, $4)`, [parent, discipline, title, content]));
  const save = (who, id, base, title, content, note) =>
    as(who, `select public.save_document($1, $2, $3, $4, $5)`, [id, base, title, content, note]);
  const publish = (who, id, rev, note) => as(who, `select public.publish_document($1, $2, $3)`, [id, rev, note]);

  const dOverview = await doc('plan', null, 'common', '게임 개요',
    '# 게임 개요\n\n소규모 탐사 어드벤처. 플레이어는 폐허가 된 연구 시설을 **조사**하며 단서를 모은다.\n\n## 핵심 재미\n- 직접 걸어 다니며 찾는 단서\n- 조사 결과를 엮어 다음 구역을 연다\n');
  await publish('plan', dOverview, 1, '첫 배포');

  const dMove = await doc('plan', null, 'dev', '캐릭터 이동',
    '# 캐릭터 이동\n\n## 1단계\n- 걷기, 달리기 (Shift)\n- 카메라 3인칭 고정\n\n## 수치\n| 항목 | 값 |\n|---|---|\n| 걷기 속도 | 3 m/s |\n| 달리기 속도 | 6 m/s |\n');
  await publish('plan', dMove, 1, '0.0.1 범위 확정');

  const dModel = await doc('art', null, 'art3d', '캐릭터 모델링 가이드',
    '# 캐릭터 모델링 가이드\n\n- 폴리곤: 15k 이하\n- 텍스처: 2048 × 2048, PBR\n- 리그: 휴머노이드 표준 본 구조\n');
  await publish('art', dModel, 1, '첫 배포');

  const dInvestigate = await doc('plan', null, 'dev', '조사 시스템',
    '# 조사 시스템\n\n## 1단계\n- 조사 가능한 물체에 다가가면 상호작용 표시\n- E 키로 조사 → 설명 패널\n');
  await publish('plan', dInvestigate, 1, '0.0.2 범위 확정');
  await save('plan', dInvestigate, 1, '조사 시스템',
    '# 조사 시스템\n\n## 1단계\n- 조사 가능한 물체에 다가가면 상호작용 표시\n- E 키로 조사 → 설명 패널\n\n## 2단계 (검토 중)\n- 조사 결과를 수첩에 자동 기록\n', '2단계 초안 추가');

  const dRecord = await doc('plan', dInvestigate, 'dev', '조사 결과 기록',
    '# 조사 결과 기록\n\n조사한 단서를 수첩 화면에 모아 보여 준다. (작성 중)\n');
  const dInventory = await doc('dev', null, 'dev', '인벤토리', '# 인벤토리\n\n아직 범위를 정하지 않았다.\n');
  const dGlossary = await doc('plan', null, 'common', '용어집', '# 용어집\n\n- **단서**: 조사로 얻는 정보 조각\n- **구역**: 문으로 나뉜 맵 단위\n');
  await publish('plan', dGlossary, 1, '첫 배포');
  void dRecord; void dInventory;

  // ── 빌드 0.0.1 (완료) ───────────────────────────────────
  const b1 = Number(await as('plan', `select public.create_build($1, $2, $3, $4, $5)`, ['0.0.1', '첫 플레이 가능 빌드', '걷고 둘러보는 최소 빌드', '2026-11-14', null]));
  await as('plan', `select public.set_build_status($1, 'active')`, [b1]);
  const c1Char = Number(await as('plan', `select public.create_category($1, $2)`, [b1, '캐릭터']));
  await as('plan', `select public.create_category($1, $2)`, [b1, '환경']);
  const item = (who, build, cat, title, discipline, kind, scope, docId) =>
    as(who, `select public.create_item($1, $2, $3, $4, $5, $6, $7)`, [build, cat, title, discipline, kind, scope, docId]).then(Number);
  const setStatus = (who, id, title, discipline, kind, scope, status, reason = null) =>
    as(who, `select public.update_item($1, $2, $3, $4, $5, $6, $7)`, [id, title, discipline, kind, scope, status, reason]);

  const i1 = await item('dev', b1, c1Char, '캐릭터 이동', 'dev', 'feature', '1단계: 걷기·달리기', dMove);
  const i2 = await item('art', b1, c1Char, '주인공 캐릭터 모델', 'art3d', 'resource', '기본 의상 1종', dModel);
  const i3 = await item('dev', b1, c1Char, '기본 상호작용', 'dev', 'feature', '', null);
  await setStatus('dev', i1, '캐릭터 이동', 'dev', 'feature', '1단계: 걷기·달리기', 'done');
  await setStatus('art', i2, '주인공 캐릭터 모델', 'art3d', 'resource', '기본 의상 1종', 'done');
  await setStatus('dev', i3, '기본 상호작용', 'dev', 'feature', '', 'dropped', '조사 시스템으로 합쳐 0.0.2에서 다시 기획');
  await as('plan', `select public.set_build_status($1, 'done', $2)`, [b1, '0.0.1 내부 플레이 테스트 완료']);

  // 0.0.1 이후 캐릭터 이동 v2 확정 → 0.0.1은 v1 그대로
  await save('plan', dMove, 1, '캐릭터 이동',
    '# 캐릭터 이동\n\n## 1단계\n- 걷기, 달리기 (Shift)\n- 카메라 3인칭 고정\n\n## 2단계\n- 앉기 (Ctrl), 앉은 상태 이동 1.5 m/s\n- 카메라 줌 (휠)\n\n## 수치\n| 항목 | 값 |\n|---|---|\n| 걷기 속도 | 3 m/s |\n| 달리기 속도 | 6.5 m/s |\n',
    '2단계 추가, 달리기 속도 조정');
  await publish('plan', dMove, 2, '0.0.2 범위 확정');

  // ── 빌드 0.0.2 (개발 중) ────────────────────────────────
  const b2 = Number(await as('plan', `select public.create_build($1, $2, $3, $4, $5)`, ['0.0.2', '조사 첫 구현', '조사 시스템 1단계와 이동 2단계', '2026-12-19', b1]));
  await as('plan', `select public.set_build_status($1, 'active')`, [b2]);
  const cats2 = await q(`select id, name from public.categories where build_id = $1`, [b2]);
  const c2Char = Number(cats2.find((c) => c.name === '캐릭터').id);
  const c2Inv = Number(await as('plan', `select public.create_category($1, $2)`, [b2, '조사']));
  const j1 = await item('dev', b2, c2Char, '캐릭터 이동 2단계', 'dev', 'feature', '앉기·카메라 줌', dMove);
  await setStatus('dev', j1, '캐릭터 이동 2단계', 'dev', 'feature', '앉기·카메라 줌', 'in_progress');
  await item('dev', b2, c2Inv, '조사 상호작용', 'dev', 'feature', '1단계만', dInvestigate);
  await item('plan', b2, c2Inv, '조사 결과 기록', 'dev', 'feature', '', null);
  const j4 = await item('art', b2, c2Inv, '조사 소품 모델 5종', 'art3d', 'resource', '책상, 서류함, 단말기, 상자, 표지판', null);

  // ── 빌드 0.0.3 (예정) + 이관 1건 ───────────────────────
  const b3 = Number(await as('plan', `select public.create_build($1, $2, $3, $4, $5)`, ['0.0.3', '구역 연결', '조사 결과로 다음 구역 열기', null, b2]));
  await as('plan', `select public.carry_over_items($1, $2, $3, false, $4)`, [b2, b3, [j4], '모델링 일정 부족으로 다음 빌드로']);

  // ── 미배정 항목 ────────────────────────────────────────
  await item('dev', null, null, '인벤토리 기본', 'dev', 'feature', '', dInventory);
  await item('plan', null, null, '사운드 가이드', 'common', 'resource', '', null);

  await q('commit');
  console.log('시드 완료: 계정 6개(승인 대기 1명 포함), 기획서 7개, 빌드 3개(0.0.1 완료·0.0.2 개발 중·0.0.3 예정), 이관 1건, 미배정 항목 2개');
} catch (e) {
  await q('rollback').catch(() => {});
  console.error('시드 실패 (전체 롤백):', e.message);
  process.exitCode = 1;
} finally {
  await db.end();
}

// ── API 경로 확인: 공개 키로 로그인해 홈 조회 ─────────────────
if (!process.exitCode) {
  const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email: 'viewer@planningtool.test', password: env.DEV_SEED_PASSWORD });
  if (error) {
    console.error('로그인 확인 실패:', error.message);
    process.exitCode = 1;
  } else {
    const { data, error: e2 } = await sb.rpc('get_home');
    console.log(e2 ? `홈 조회 실패: ${e2.message}` : `로그인·홈 조회 확인 (열람자): 현재 빌드 ${data?.current_build?.name ?? '없음'}, 미배정 ${data?.unassigned_count ?? '?'}건`);
    await sb.auth.signOut();
  }
}
