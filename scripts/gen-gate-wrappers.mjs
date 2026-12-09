// S4 게이트 래퍼 마이그레이션 생성기 (docs/DESIGN-ai-cli.md 5.4)
//
//   node scripts/gen-gate-wrappers.mjs            → supabase/migrations/20261213000003_cli_gate_wrappers.sql 생성
//   node scripts/gen-gate-wrappers.mjs --check    → 커밋된 파일이 생성 결과와 같은지 확인(다르면 종료 코드 1)
//
// 앞선 마이그레이션을 PGlite에 적용한 뒤 카탈로그에서 시그니처·기본값·반환형·실행 권한을 읽는다.
// 각 RPC를 app.<이름>__core로 옮기고, 같은 이름·인자·기본값·실행 권한의 public 래퍼가
// app.pt_gate('<이름>')를 부른 다음 원래 함수를 호출한다.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLite, migrationsDir } from './lite/load.mjs';

const TARGET = '20261213000003_cli_gate_wrappers.sql';
const check = process.argv.includes('--check');

// 게이트 없이 사전 검사만 하는 service 전용 함수, 또는 게이트 뒤에 추가로 부르는 검사
const GUARDS = {
  set_user_role: 'perform app.guard_ai_target(null, p_user_id);',
  set_user_status: 'perform app.guard_ai_target(null, p_user_id);',
  admin_begin_delete_user: 'perform app.guard_ai_target(p_actor, p_target);',
  admin_begin_password_reset: 'perform app.guard_ai_target(p_actor, p_target);',
};
const SERVICE_ONLY = ['admin_begin_delete_user', 'admin_begin_password_reset'];

const db = await openLite({ before: TARGET });
const ops = (await db.query('select op from app.pt_ops order by op')).rows.map((r) => r.op);
const names = [...ops, ...SERVICE_ONLY].sort();

const rows = (await db.query(`
  select p.proname, pg_get_function_identity_arguments(p.oid) as ident, pg_get_function_arguments(p.oid) as args,
    pg_get_function_result(p.oid) as result, p.proretset, p.prorettype = 'void'::regtype as is_void,
    coalesce(p.proargnames, '{}') as argnames, coalesce(p.proargmodes::text[], '{}') as argmodes,
    has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
    has_function_privilege('service_role', p.oid, 'execute') as service_exec,
    has_function_privilege('anon', p.oid, 'execute') as anon_exec
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = any($1::text[])
  order by p.proname`, [names])).rows;

const found = new Set(rows.map((r) => r.proname));
const missing = names.filter((n) => !found.has(n));
if (missing.length) throw new Error(`public에 없는 함수: ${missing.join(', ')}`);
const dupes = rows.filter((r, i) => rows.findIndex((x) => x.proname === r.proname) !== i);
if (dupes.length) throw new Error(`오버로드가 있는 함수: ${dupes.map((r) => r.proname).join(', ')}`);

const deps = (await db.query(`
  select distinct p.proname, d.classid::regclass::text as kind
  from pg_depend d join pg_proc p on p.oid = d.refobjid join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = any($1::text[]) and d.deptype = 'n'
    and d.classid <> 'pg_proc'::regclass`, [names])).rows;
if (deps.length) throw new Error(`래퍼로 옮기면 게이트를 건너뛰는 의존 객체: ${JSON.stringify(deps)}`);
await db.close();

const out = [
  '-- v0.5.0 CLI S4: 쓰기 RPC 게이트 래퍼 (docs/DESIGN-ai-cli.md 5.4)',
  '-- 생성 파일. 직접 고치지 말고 `node scripts/gen-gate-wrappers.mjs`로 다시 만든다.',
  '-- 각 RPC의 원래 함수는 app.<이름>__core로 옮기고, 같은 이름·인자·기본값·실행 권한의 public 래퍼가',
  "-- app.pt_gate('<이름>')(능력·AI 실효 역할·AI 쓰기 한도·요청 영수증)를 부른 뒤 원래 함수를 호출한다.",
  '',
];

for (const r of rows) {
  const name = r.proname;
  const inArgs = r.argnames.filter((_, i) => !r.argmodes.length || ['i', 'b', 'v'].includes(r.argmodes[i]));
  const call = `app.${name}__core(${inArgs.join(', ')})`;
  const gate = SERVICE_ONLY.includes(name) ? [] : [`  perform app.pt_gate('${name}');`];
  const guard = GUARDS[name] ? [`  ${GUARDS[name]}`] : [];
  // 게이트가 넣은 AI 실효 역할은 이 호출이 끝나면 이전 값으로 되돌린다(중첩 RPC·같은 트랜잭션의 다른 호출로 새지 않게).
  const restore = `  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);`;
  const declare = r.is_void || r.proretset ? ['declare', "  v_prev text := current_setting('pt.ai_role', true);"]
    : ['declare', "  v_prev text := current_setting('pt.ai_role', true);", `  v_result ${r.result};`];
  const body = r.is_void ? [`  perform ${call};`, restore]
    : r.proretset ? [`  return query select * from ${call};`, restore, '  return;']
      : [`  v_result := ${call};`, restore, '  return v_result;'];
  const grants = [r.auth_exec && 'authenticated', r.service_exec && 'service_role', r.anon_exec && 'anon'].filter(Boolean);
  out.push(
    `-- ${name}`,
    `alter function public.${name}(${r.ident}) rename to ${name}__core;`,
    `alter function public.${name}__core(${r.ident}) set schema app;`,
    `revoke execute on function app.${name}__core(${r.ident}) from public, anon, authenticated, service_role;`,
    `create function public.${name}(${r.args}) returns ${r.result}`,
    `language plpgsql security definer set search_path = '' as $w$`,
    ...declare,
    'begin',
    ...gate,
    ...guard,
    ...body,
    'end $w$;',
    `revoke execute on function public.${name}(${r.ident}) from public;`,
    ...(grants.length ? [`grant execute on function public.${name}(${r.ident}) to ${grants.join(', ')};`] : []),
    '',
  );
}
out.push("notify pgrst, 'reload schema';", '');
const sql = out.join('\n');
const path = join(migrationsDir, TARGET);

if (check) {
  let current = '';
  try { current = readFileSync(path, 'utf8'); } catch {}
  if (current.replace(/\r\n/g, '\n') !== sql) {
    console.error(`${TARGET}가 생성 결과와 다릅니다. node scripts/gen-gate-wrappers.mjs를 실행하세요.`);
    process.exit(1);
  }
  console.log(`${TARGET}: 생성 결과와 같음 (${rows.length}개 래퍼)`);
} else {
  writeFileSync(path, sql);
  console.log(`${TARGET} 생성: ${rows.length}개 래퍼`);
}
