-- 메신저 티켓 발급 검사와 명부 (docs/design/messenger-design.md 4.3, 5.3)
select no_plan();
select tests.put('adm', tests.create_user('m_adm', 'admin')::text);
select tests.put('ed', tests.create_user('m_ed', 'editor')::text);
select tests.put('vw', tests.create_user('m_vw', 'viewer')::text);
select tests.put('off', tests.create_user('m_off', 'editor', 'disabled')::text);
select tests.put('pend', tests.create_user('m_pend', 'viewer', 'pending')::text);
select tests.put('ai', tests.create_user('m_ai', 'viewer', 'pending')::text);
select tests.try_as(tests.u('adm'), format('select public.approve_user_v2(%L)', jsonb_build_object(
  'user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
update public.profiles set must_change_password = true where id = tests.u('vw');

-- ── 권한: service 역할(Edge Function)만 ──
select ok(not has_function_privilege('anon', 'public.app_messenger_ticket_check(uuid)', 'execute'), 'anon은 부를 수 없다');
select ok(not has_function_privilege('authenticated', 'public.app_messenger_ticket_check(uuid)', 'execute'), '로그인 사용자도 직접 부를 수 없다');
select ok(has_function_privilege('service_role', 'public.app_messenger_ticket_check(uuid)', 'execute'), 'service 역할은 부른다');
select ok(not has_table_privilege('authenticated', 'app.messenger_ticket_ticks', 'select')
  and not has_table_privilege('service_role', 'app.messenger_ticket_ticks', 'insert'), '발급 횟수 표는 직접 못 만진다');
select is(tests.try_as(tests.u('ed'), format('select public.app_messenger_ticket_check(%L)', tests.u('ed'))), '42501', '사용자 토큰으로 부르면 거부');

-- ── 발급 대상 검사 ──
select is(tests.try(format('select public.app_messenger_ticket_check(%L)', tests.u('off'))), 'PT403', '비활성 사용자 거부');
select is(tests.try(format('select public.app_messenger_ticket_check(%L)', tests.u('pend'))), 'PT403', '승인 전 사용자 거부');
select is(tests.try(format('select public.app_messenger_ticket_check(%L)', tests.u('vw'))), 'PT403', '임시 비밀번호 사용자 거부');
select is(tests.try(format('select public.app_messenger_ticket_check(%L)', gen_random_uuid())), 'PT403', '없는 사용자 거부');
select is(tests.try(format('select public.app_messenger_ticket_check(%L)', tests.u('ai'))), 'ok', '유효한 위임자의 AI는 받는다');

-- ── 명부 ──
select tests.put('d1', public.app_messenger_ticket_check(tests.u('ed'))::text);
select is((tests.id('d1')::jsonb->>'actor')::uuid, tests.u('ed'), '호출자');
select ok((select count(*) from jsonb_array_elements(tests.id('d1')::jsonb->'members')) = (select count(*) from public.profiles), '구성원 전원(비활성·승인 전 포함)');
select is((select m from jsonb_array_elements(tests.id('d1')::jsonb->'members') m where m->>'id' = tests.u('ai')::text) - 'display_name',
  jsonb_build_object('id', tests.u('ai'), 'role', 'ai_drafter', 'status', 'active', 'job', null, 'is_ai', true, 'temp_password', false,
    'delegate_id', tests.u('ed'), 'effective_role', 'editor', 'chat_caps', '["chat.write"]'::jsonb),
  'AI 항목: 위임자·실효 역할, chat 능력만(자동 부여 chat.write, 문서 능력은 빠진다)');
select is((select m->>'temp_password' from jsonb_array_elements(tests.id('d1')::jsonb->'members') m where m->>'id' = tests.u('vw')::text), 'true', '임시 비밀번호 표시');
select is((select m->'effective_role' from jsonb_array_elements(tests.id('d1')::jsonb->'members') m where m->>'id' = tests.u('ed')::text), 'null'::jsonb, '사람은 실효 역할 null');
select tests.put('d2', public.app_messenger_ticket_check(tests.u('ed'))::text);
select ok((tests.id('d2')::jsonb->>'dir_issued_at')::bigint > (tests.id('d1')::jsonb->>'dir_issued_at')::bigint, '명부 시각은 엄격히 커진다');

-- 위임자가 무효가 되면 AI는 거부, 명부의 실효 역할은 null
update public.profiles set role = 'viewer' where id = tests.u('ed');
select is(tests.try(format('select public.app_messenger_ticket_check(%L)', tests.u('ai'))), 'PT403', '위임자가 열람자가 되면 AI 거부');
select is((select m->'effective_role' from jsonb_array_elements(public.app_messenger_ticket_check(tests.u('adm'))->'members') m where m->>'id' = tests.u('ai')::text),
  'null'::jsonb, '무효 위임 AI의 실효 역할은 null');

-- ── 이력과 한도 ──
select is((select count(*)::int from public.change_log where action like '%messenger%' or action like '%ticket%'), 0, '발급은 change_log에 남지 않는다');
insert into app.messenger_ticket_ticks (uid) select tests.u('adm') from generate_series(1, 60);
select is(tests.try(format('select public.app_messenger_ticket_check(%L)', tests.u('adm'))), 'PT429', '시간당 60회 넘으면 거부');
update app.messenger_ticket_ticks set issued_at = now() - interval '61 minutes' where uid = tests.u('adm');
select is(tests.try(format('select public.app_messenger_ticket_check(%L)', tests.u('adm'))), 'ok', '한 시간이 지나면 다시 받는다');
update app.messenger_ticket_ticks set issued_at = now() - interval '3 hours' where uid = tests.u('adm');
select public.app_messenger_ticket_check(tests.u('ed'));
select is((select count(*)::int from app.messenger_ticket_ticks where uid = tests.u('adm')), 0, '두 시간 넘은 기록은 지운다');

select * from finish();
