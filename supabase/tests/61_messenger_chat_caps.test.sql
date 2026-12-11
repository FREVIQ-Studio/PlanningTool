-- 메신저 AI 능력 chat.* (docs/design/messenger-design.md 10.3, 17.2 M-1)
select no_plan();
select tests.put('admin', tests.create_user('m_adm', 'admin')::text);
select tests.put('ed', tests.create_user('m_ed', 'editor')::text);
select tests.put('ai_e', tests.create_user('m_ai_e', 'viewer', 'pending')::text);
select tests.put('ai_a', tests.create_user('m_ai_a', 'viewer', 'pending')::text);
select is(tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai_e'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed')))), 'ok', 'editor 위임 AI 승인');
select is(tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai_a'), 'role', 'ai_drafter', 'delegate_of', tests.u('admin')))), 'ok', 'admin 위임 AI 승인');

-- 목록
select ok(app.ai_capabilities() @> array['chat.write', 'chat.manage', 'chat.admin'], '능력 목록에 chat.* 셋');
select ok(not (app.ai_default_capabilities() && array['chat.manage', 'chat.admin']), '자동 부여 목록에 chat.manage·chat.admin 없음');
select ok('chat.write' = any (app.ai_default_capabilities()), '자동 부여 목록에 chat.write');
select is(cardinality(app.ai_default_capabilities()), cardinality(app.ai_capabilities()) - 2, '자동 부여 = 전체 - 명시 둘');
select is(tests.val_as(tests.u('ed'), $$select jsonb_array_length(public.list_ai_capabilities()->'capabilities')::text$$), cardinality(app.ai_capabilities())::text, '구성원은 능력 목록을 읽는다');
select is(tests.val_as(tests.u('ai_e'), $$select public.list_ai_capabilities()->'explicit'->>0$$), 'chat.manage', 'AI도 목록을 읽는다');

-- 자동 부여
select ok(exists (select 1 from public.ai_grants where ai_user = tests.u('ai_e') and capability = 'chat.write'), '새 AI는 chat.write를 받는다');
select ok(not exists (select 1 from public.ai_grants where ai_user = tests.u('ai_e') and capability in ('chat.manage', 'chat.admin')), '새 AI는 chat.manage·chat.admin을 받지 않는다');
select is(tests.val_as(tests.u('ai_e'), $$select (public.get_my_caps()->'capabilities') ? 'chat.write' and not (public.get_my_caps()->'capabilities') ? 'chat.manage'$$), 'true', 'AI의 get_my_caps에 chat.write만');
select is(tests.val_as(tests.u('ed'), $$select (public.get_my_caps()->'capabilities') ? 'chat.admin'$$), 'true', '사람은 모든 능력이 보인다');

-- preset all은 자동 부여 목록
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'preset', 'none', 'reason', '전부 회수'))), 'ok', '전부 회수');
select is((select count(*)::int from public.ai_grants where ai_user = tests.u('ai_e')), 0, '회수 뒤 0개');
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'preset', 'all', 'reason', '전부 부여'))), 'ok', 'preset all');
select is((select count(*)::int from public.ai_grants where ai_user = tests.u('ai_e')), cardinality(app.ai_default_capabilities()), 'preset all은 자동 부여 목록만');

-- chat.manage는 사람 관리자가 명시해서 준다
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'grant', jsonb_build_array('chat.manage'), 'reason', '채널 관리'))), 'ok', 'chat.manage 부여');
select ok(exists (select 1 from public.ai_grants where ai_user = tests.u('ai_e') and capability = 'chat.manage'), 'chat.manage 있음');
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'preset', 'all', 'grant', jsonb_build_array('chat.manage'), 'reason', '전부와 관리'))), 'ok', 'preset all + grant');
select ok(exists (select 1 from public.ai_grants where ai_user = tests.u('ai_e') and capability = 'chat.manage'), 'preset all이 명시 부여를 지우지 않는다');

-- chat.admin은 위임자가 admin일 때만
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'grant', jsonb_build_array('chat.admin'), 'reason', '메신저 관리'))), 'PT422', 'editor 위임 AI에게 chat.admin 거부');
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_a'), 'grant', jsonb_build_array('chat.admin'), 'reason', '메신저 관리'))), 'ok', 'admin 위임 AI에게 chat.admin');
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'revoke', jsonb_build_array('chat.write'), 'reason', '쓰기 회수'))), 'ok', 'chat.write 회수');
select ok(not exists (select 1 from public.ai_grants where ai_user = tests.u('ai_e') and capability = 'chat.write'), 'chat.write 회수됨');
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'grant', jsonb_build_array('chat.bogus'), 'reason', '모름'))), 'PT422', '모르는 chat 능력 거부');
select is(tests.try_as(tests.u('ai_a'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'grant', jsonb_build_array('chat.write'), 'reason', 'AI 시도'))), 'PT403', 'AI는 능력을 바꿀 수 없다');

-- 실행 권한
select ok(not has_function_privilege('anon', 'public.list_ai_capabilities()', 'execute'), '비로그인은 목록을 못 읽는다');
select ok(not has_function_privilege('authenticated', 'app.ai_default_capabilities()', 'execute'), 'app 함수는 클라이언트가 직접 부를 수 없다');

select * from finish();
