-- 가입·승인·역할 (DESIGN 5장)
select plan(24);

-- 가입 트리거
insert into auth.users (id, email, raw_user_meta_data)
values ('00000000-0000-4000-8000-000000000001', 'new1@planning.test',
        '{"display_name":"  홍   길동  ","discipline":"dev"}');
select results_eq(
  $$select display_name, role, status, discipline from public.profiles where id = '00000000-0000-4000-8000-000000000001'$$,
  $$values ('홍 길동'::text, 'viewer'::text, 'pending'::text, 'dev'::text)$$,
  '가입하면 pending/viewer 프로필이 생기고 이름 공백이 정리됨'
);

insert into auth.users (id, email, raw_user_meta_data)
values ('00000000-0000-4000-8000-000000000002', 'weird.name@planning.test',
        '{"display_name":"","discipline":"hacker"}');
select results_eq(
  $$select display_name, discipline from public.profiles where id = '00000000-0000-4000-8000-000000000002'$$,
  $$values ('weird.name'::text, null::text)$$,
  '잘못된 메타데이터: 이름은 이메일 앞부분, 직군은 NULL (가입은 성공)'
);

insert into auth.users (id, email, raw_user_meta_data)
values ('00000000-0000-4000-8000-000000000003', 'long@planning.test',
        jsonb_build_object('display_name', repeat('가', 80)));
select is((select char_length(display_name) from public.profiles where id = '00000000-0000-4000-8000-000000000003'), 40,
  '긴 이름은 40자로 자름');

-- 첫 관리자 (원격 개발 DB에 시드 관리자가 있어도 되도록 이 트랜잭션 안에서만 기존 관리자를 비활성으로 본다)
update public.profiles set status = 'disabled' where role = 'admin' and status = 'active';
select is(tests.try($$select app.bootstrap_admin('new1@planning.test')$$), 'ok', 'bootstrap_admin: 관리자가 없으면 지정');
select is((select role || '/' || status from public.profiles where id = '00000000-0000-4000-8000-000000000001'), 'admin/active',
  'bootstrap 대상이 활성 관리자가 됨');
select isnt(tests.try($$select app.bootstrap_admin('weird.name@planning.test')$$), 'ok', '관리자가 있으면 bootstrap 거부');

-- 가입 코드
select is(tests.try_as('00000000-0000-4000-8000-000000000001', $$select public.set_signup_code('team-code-1234')$$), 'ok',
  '관리자가 가입 코드 설정');
select is(tests.try($$insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), 'nocode@planning.test', '{}')$$), 'PT403',
  '가입 코드 없으면 가입 거부');
select is(tests.try($$insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), 'badcode@planning.test', '{"signup_code":"wrong"}')$$),
  'PT403', '틀린 가입 코드 거부');
select is(tests.try($$insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), 'okcode@planning.test', '{"signup_code":" team-code-1234 ","display_name":"코드"}')$$),
  'ok', '맞는 가입 코드로 가입');
select ok((select not (raw_user_meta_data ? 'signup_code') from auth.users where email = 'okcode@planning.test'),
  '가입 코드는 auth.users 메타데이터에 남지 않음');
select is(tests.try_as('00000000-0000-4000-8000-000000000001', $$select public.set_signup_code(null)$$), 'ok', '가입 코드 해제');

-- 승인
select is(tests.try_as('00000000-0000-4000-8000-000000000002', $$select public.approve_user('00000000-0000-4000-8000-000000000003', 'editor', 'planning')$$),
  'PT403', 'pending 사용자는 승인 불가');
select is(tests.try_as('00000000-0000-4000-8000-000000000001', $$select public.approve_user('00000000-0000-4000-8000-000000000003', 'editor', 'planning')$$),
  'ok', '관리자가 pending 사용자 승인');
select is(tests.try_as('00000000-0000-4000-8000-000000000001', $$select public.approve_user('00000000-0000-4000-8000-000000000003', 'admin', null)$$),
  'PT422', '이미 승인된 사용자는 재승인으로 역할을 바꿀 수 없음');

-- 마지막 관리자 보호
select is(tests.try_as('00000000-0000-4000-8000-000000000001', $$select public.set_user_role('00000000-0000-4000-8000-000000000001', 'viewer', '테스트')$$),
  'PT422', '자기 자신의 역할은 바꿀 수 없음');
select is(tests.try_as('00000000-0000-4000-8000-000000000001', $$select public.set_user_role('00000000-0000-4000-8000-000000000003', 'admin', '')$$),
  'PT422', '역할 변경은 사유 필수');
select is(tests.try_as('00000000-0000-4000-8000-000000000001', $$select public.set_user_role('00000000-0000-4000-8000-000000000003', 'admin', '공동 관리')$$),
  'ok', '역할 변경');
select is(tests.try_as('00000000-0000-4000-8000-000000000003', $$select public.set_user_status('00000000-0000-4000-8000-000000000001', 'disabled', '퇴사')$$),
  'ok', '관리자가 둘이면 한 명 비활성화 가능');
select is(tests.try_as('00000000-0000-4000-8000-000000000003', $$select public.set_user_role('00000000-0000-4000-8000-000000000002', 'admin', 'x')$$),
  'PT422', 'pending 사용자는 역할 변경 대신 승인');

-- disabled·pending의 프로필 수정 금지, 본인 프로필 조회
select is(tests.try_as('00000000-0000-4000-8000-000000000001', $$select public.update_my_profile('새 이름')$$), 'PT403',
  'disabled 사용자는 표시 이름을 바꿀 수 없음');
select is(tests.try_as('00000000-0000-4000-8000-000000000002', $$select public.update_my_profile('새 이름')$$), 'PT403',
  'pending 사용자는 표시 이름을 바꿀 수 없음');
select is(tests.val_as('00000000-0000-4000-8000-000000000002', $$select status from public.get_my_profile()$$), 'pending',
  'pending 사용자도 본인 상태는 조회 가능 (승인 대기 화면)');
select is(tests.try_as('00000000-0000-4000-8000-000000000003', $$select must_change_password from public.profiles$$), '42501',
  '프로필 관리 칸은 직접 읽을 수 없음 (이메일은 profiles에 아예 없음)');

select * from finish();
