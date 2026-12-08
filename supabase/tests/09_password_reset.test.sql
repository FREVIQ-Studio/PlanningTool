-- 구형 Edge는 Auth 변경 전에 실패해야 한다.
select plan(3);
select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('ed', tests.create_user('editor', 'editor')::text);
select is(tests.try(format('select public.admin_mark_password_reset(%L, %L, %L)', tests.u('ed'), tests.u('admin'), '분실')),
  'PT426', '구형 Edge에 재배포 오류를 반환한다');
select ok(not (select must_change_password from public.profiles where id = tests.u('ed')), '구형 RPC는 플래그를 바꾸지 않는다');
select ok(not has_function_privilege('authenticated', 'public.admin_mark_password_reset(uuid, uuid, text)', 'execute'),
  '구형 RPC 실행 권한은 서비스 역할에만 남는다');
select * from finish();
