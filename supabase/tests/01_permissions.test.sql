-- 권한 허용 목록 검사 (DESIGN 3.4, 7.2)
select plan(9);

-- 확장(pgtap, pg_trgm 등)에 속한 함수는 제외하고 public·app 함수만 본다
create temp view fn as
select p.oid, n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'app')
  and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');

select is(
  array(select sig from fn where has_function_privilege('anon', oid, 'execute') order by sig),
  array['public.ping()'],
  'anon이 실행할 수 있는 함수는 ping 하나뿐'
);

select is(
  array(select sig from fn where has_function_privilege('authenticated', oid, 'execute') and sig like 'app.%' order by sig),
  array['app.is_member()', 'app.like_pattern(p text)', 'app.my_role()', 'app.valid_attachment_path(p_name text)'],
  'authenticated가 실행할 수 있는 app 함수는 RLS·검색용 4개뿐'
);

select ok(
  not has_function_privilege('authenticated', 'app.bootstrap_admin(text)', 'execute')
  and not has_function_privilege('service_role', 'app.bootstrap_admin(text)', 'execute'),
  'bootstrap_admin은 postgres만'
);

select ok(
  not has_function_privilege('authenticated', 'public.admin_mark_password_reset(uuid, uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.admin_mark_password_reset(uuid, uuid, text)', 'execute'),
  'admin_mark_password_reset은 service_role(Edge Function)만'
);

select ok(
  not has_function_privilege('authenticated', 'app.log(uuid, text, text, text, text, text, bigint, bigint, jsonb)', 'execute'),
  'app.log는 클라이언트가 직접 부를 수 없음'
);

select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v', 'p')
     and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
     and (has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update')
          or has_table_privilege('authenticated', c.oid, 'delete') or has_table_privilege('authenticated', c.oid, 'truncate')
          or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update')
          or has_table_privilege('anon', c.oid, 'delete') or has_table_privilege('anon', c.oid, 'truncate'))),
  0,
  'anon·authenticated는 public 테이블·뷰에 쓰기 권한이 없음'
);

select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v')
     and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e') and has_table_privilege('anon', c.oid, 'select')),
  0,
  'anon은 public 테이블·뷰를 읽을 수 없음'
);

select ok(
  not has_column_privilege('authenticated', 'public.profiles', 'must_change_password', 'select')
  and not has_table_privilege('authenticated', 'public.app_settings', 'select'),
  'profiles 관리 칸과 app_settings는 직접 읽을 수 없음'
);

select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
     and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')),
  0,
  '모든 public 테이블에 RLS가 켜져 있음'
);

select * from finish();
