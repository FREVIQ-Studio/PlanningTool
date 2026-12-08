-- 관리자 비밀번호 재설정 표시 (Edge Function admin-reset-password가 service_role로 호출, DESIGN 5.5)
select plan(7);

select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('ed', tests.create_user('editor', 'editor')::text);
select tests.put('pend', tests.create_user('pending', 'viewer', 'pending')::text);

select is(tests.try(format($$select public.admin_mark_password_reset('%s', '%s', '분실')$$, tests.u('ed'), tests.u('ed'))), 'PT403',
  '관리자가 아니면 거부');
select is(tests.try(format($$select public.admin_mark_password_reset('%s', '%s', '')$$, tests.u('ed'), tests.u('admin'))), 'PT422',
  '사유 필수');
select is(tests.try(format($$select public.admin_mark_password_reset('%s', '%s', '분실')$$, tests.u('admin'), tests.u('admin'))), 'PT422',
  '자기 비밀번호는 거부');
select is(tests.try(format($$select public.admin_mark_password_reset('%s', '%s', '분실')$$, tests.u('pend'), tests.u('admin'))), 'PT422',
  '승인 대기자는 거부');
select is(tests.try(format($$select public.admin_mark_password_reset('%s', '%s', '분실 신고')$$, tests.u('ed'), tests.u('admin'))), 'ok',
  '관리자가 재설정 표시');
select ok((select must_change_password from public.profiles where id = tests.u('ed')), '대상은 다음 로그인 때 비밀번호 변경 필요');
select is((select reason from public.change_log where entity_id = tests.id('ed') and action = 'reset_password'), '분실 신고',
  '이력에 사유 기록 (비밀번호는 기록하지 않음)');

select * from finish();
