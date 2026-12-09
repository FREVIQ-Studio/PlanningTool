-- 구성원 목록 조회(useMembers)에 필요한 profiles 열 권한
select no_plan();

select tests.put('ed', tests.create_user('ed_isai', 'editor')::text);
select tests.put('vw', tests.create_user('vw_isai', 'viewer')::text);

select is(
  array(select a.attname::text from pg_attribute a
        where a.attrelid = 'public.profiles'::regclass and a.attnum > 0 and not a.attisdropped
          and has_column_privilege('authenticated', 'public.profiles', a.attname, 'select')
        order by a.attname collate "C"),
  array['discipline', 'display_name', 'id', 'is_ai', 'role', 'status'],
  'authenticated가 읽는 profiles 열은 구성원 목록에 필요한 여섯 개뿐'
);
select ok(
  not has_column_privilege('anon', 'public.profiles', 'is_ai', 'select')
  and not has_column_privilege('anon', 'public.profiles', 'id', 'select')
  and not has_table_privilege('anon', 'public.profiles', 'select'),
  'anon은 profiles를 여전히 읽지 못함'
);
select ok(
  not has_column_privilege('authenticated', 'public.profiles', 'is_ai', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'is_ai', 'insert'),
  'is_ai는 읽기만 열림'
);

-- 앱의 구성원 목록 질의를 그대로 실행
select is(tests.try_as(tests.u('ed'), $$select id, display_name, role, discipline, status, is_ai from public.profiles order by display_name$$),
  'ok', 'editor가 구성원 목록(is_ai 포함)을 읽음');
select ok(tests.count_as(tests.u('vw'), $$select id, is_ai from public.profiles where status = 'active' and not is_ai$$) >= 2,
  'viewer도 사람 구성원만 걸러 읽음');
select is(tests.try_as(tests.u('ed'), $$select must_change_password from public.profiles$$), '42501', '관리 칸은 여전히 막힘');

select is(tests.try_as(null, $$select id, is_ai from public.profiles$$), '42501', 'anon으로 실제 조회해도 막힘');

select * from finish();
