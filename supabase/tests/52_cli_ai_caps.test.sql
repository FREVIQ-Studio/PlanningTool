-- v0.5.0 CLI S2: AI 능력, 위임자 실효 역할, 회수·만료, 자기 권한 변경 금지 (docs/DESIGN-ai-cli.md 5.4)
select no_plan();
select tests.put('admin', tests.create_user('c_adm', 'admin')::text);
select tests.put('admin2', tests.create_user('c_adm2', 'admin')::text);
select tests.put('ed', tests.create_user('c_ed', 'editor')::text);
select tests.put('vw', tests.create_user('c_vw', 'viewer')::text);
select tests.put('ai_e', tests.create_user('c_ai_e', 'viewer', 'pending')::text);
select tests.put('ai_a', tests.create_user('c_ai_a', 'viewer', 'pending')::text);
select is(tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai_e'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed')))), 'ok', 'editor 위임 AI 승인');
select is(tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai_a'), 'role', 'ai_drafter', 'delegate_of', tests.u('admin2')))), 'ok', 'admin 위임 AI 승인');

-- 기본 부여
select is((select count(*)::int from public.ai_grants where ai_user = tests.u('ai_e')), cardinality(app.ai_default_capabilities()), '승인된 AI는 자동 부여 능력 전부를 받는다(chat.manage·chat.admin 제외, 20261215000011)');
select is(tests.val_as(tests.u('ai_e'), $$select jsonb_array_length(public.get_my_caps()->'capabilities')::text$$), cardinality(app.ai_default_capabilities())::text, 'AI는 자기 능력을 조회한다');
select is(tests.val_as(tests.u('ai_e'), $$select public.get_my_caps()->>'effective_role'$$), 'editor', 'editor 위임 AI의 실효 역할');
select is(tests.val_as(tests.u('ai_a'), $$select public.get_my_caps()->>'effective_role'$$), 'admin', 'admin 위임 AI의 실효 역할');

-- 쓰기: editor 범위
select is(tests.try_as(tests.u('ai_e'), $$select public.create_build('7.7.1')$$), 'ok', 'AI 빌드 생성');
select ok((select data->>'by_ai' = 'true' and (data->>'delegator')::uuid = tests.u('ed') from public.change_log
  where actor_id = tests.u('ai_e') and entity_type = 'build' order by id desc limit 1), 'AI 쓰기는 이력에 by_ai·위임자');
select tests.put('b1', (select id::text from public.builds where name = '7.7.1'));
select tests.put('cat', tests.val_as(tests.u('ai_e'), format($$select public.create_category(%s, 'AI 카테고리')$$, tests.id('b1'))));
select tests.put('issue', tests.val_as(tests.u('ai_e'), $$select public.create_issue('{"title":"AI 이슈"}'::jsonb)$$));
select ok(tests.id('issue') is not null, 'AI 이슈 생성');
select is(tests.try_as(tests.u('ai_e'), format($$select public.add_comment('issue', %s, 'AI 댓글', 'comment', null, null)$$, tests.id('issue'))), 'ok', 'AI 댓글');
select is(tests.try_as(tests.u('ai_e'), $$select public.create_calendar_event('{"title":"AI 일정","start_date":"2026-12-20"}'::jsonb)$$), 'ok', 'AI 일정');
select tests.put('doc', tests.val_as(tests.u('ai_e'), $$select public.create_document_v2('{"title":"AI 문서","content":"본문","discipline":"dev","reason":"테스트 생성","kind":"markdown"}'::jsonb)->>'id'$$));
select is(tests.try_as(tests.u('ai_e'), format($$select public.publish_document(%s, 1, 'AI 확정')$$, tests.id('doc'))), 'ok', 'AI 확정');
select is(tests.try_as(tests.u('ai_e'), format($$select public.acquire_edit_lease(%s, 'cli:test')->>'acquired'$$, tests.id('doc'))), 'ok', 'AI 편집 임대');

-- 관리자 RPC: 위임자가 관리자일 때만
select is(tests.try_as(tests.u('ai_e'), $$select public.list_users_admin()$$), 'PT403', 'editor 위임 AI는 관리자 조회 불가');
select is(tests.try_as(tests.u('ai_a'), $$select public.list_users_admin()$$), 'ok', 'admin 위임 AI는 관리자 조회');
select is(tests.try_as(tests.u('ai_e'), format($$select public.delete_build_v2(%s, 'AI 삭제')$$, tests.id('b1'))), 'PT403', 'editor 위임 AI는 빌드 삭제 불가(관리자 RPC)');
select is(tests.try_as(tests.u('ai_a'), format($$select public.restore_document(%s, '복원 시험')$$, tests.id('doc'))), 'ok', 'admin 위임 AI는 관리자 RPC(문서 복원)를 통과');
select is(tests.try_as(tests.u('ai_a'), format($$select public.set_user_status(%L, 'disabled', 'AI 시험')$$, tests.u('vw'))), 'ok', 'admin 위임 AI가 사람 계정 상태 변경');
select is(tests.try_as(tests.u('ai_a'), format($$select public.set_user_status(%L, 'disabled', 'AI 시험')$$, tests.u('ai_e'))), 'PT403', 'AI는 AI 계정 상태를 바꿀 수 없다');
select is(tests.try_as(tests.u('ai_a'), format($$select public.set_ai_delegate(%L, %L, 'AI 시험')$$, tests.u('ai_e'), tests.u('admin'))), 'PT403', 'AI는 위임을 바꿀 수 없다');
select is(tests.try_as(tests.u('ai_a'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'preset', 'none', 'reason', 'AI 시험'))), 'PT403', 'AI는 AI 능력을 바꿀 수 없다');
select is(tests.try_as(tests.u('ai_a'), $$select public.list_ai_grants_admin()$$), 'PT403', 'AI는 능력 목록을 볼 수 없다');
select is(tests.try_as(tests.u('ai_e'), format($$insert into public.ai_grants (ai_user, capability) values (%L, 'admin.users')$$, tests.u('ai_e'))), '42501', '능력 표 직접 쓰기 거부');

-- 회수·만료
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'revoke', jsonb_build_array('issue.write'), 'reason', '이슈 회수'))), 'ok', '관리자가 능력 회수');
select ok((select data->>'via' is null and action = 'set_ai_grants' from public.change_log where entity_type = 'profile' and entity_id = tests.u('ai_e')::text order by id desc limit 1), '능력 변경 이력');
select is(tests.try_as(tests.u('ai_e'), $$select public.create_issue('{"title":"회수 뒤"}'::jsonb)$$), 'PT403', '회수된 능력은 거부');
select is(tests.last_error(), 'AI 계정에 issue.write 능력이 없습니다.', '어느 능력이 없는지 알린다');
update public.ai_grants set expires_at = now() - interval '1 minute' where ai_user = tests.u('ai_e') and capability = 'comment';
select is(tests.try_as(tests.u('ai_e'), format($$select public.add_comment('issue', %s, '만료', 'comment', null, null)$$, tests.id('issue'))), 'PT403', '만료된 능력은 거부');
select is(tests.try_as(tests.u('admin'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'preset', 'all', 'reason', '전부 복구'))), 'ok', '전부 다시 부여');
select is(tests.try_as(tests.u('ai_e'), $$select public.create_issue('{"title":"복구 뒤"}'::jsonb)$$), 'ok', '다시 부여되면 허용');
select is(tests.try_as(tests.u('ed'), format($$select public.set_ai_grants_admin(%L)$$, jsonb_build_object('user_id', tests.u('ai_e'), 'preset', 'none', 'reason', '편집자 시도'))), 'PT403', 'editor는 능력을 바꿀 수 없다');

-- 위임자 비활성화 → 전부 차단
select is(tests.try_as(tests.u('admin'), format($$select public.set_user_status(%L, 'disabled', '위임자 정지')$$, tests.u('ed'))), 'ok', '위임자 비활성');
select is(tests.try_as(tests.u('ai_e'), $$select public.create_build('7.7.2')$$), 'PT403', '위임자가 비활성이면 AI 쓰기 차단');
select is(tests.count_as(tests.u('ai_e'), $$select 1 from public.builds$$), 0::bigint, '위임자가 비활성이면 AI 읽기도 0행');

-- 게이트 실효 역할은 다른 호출로 새지 않는다
select is(current_setting('pt.ai_role', true), '', '실효 역할 설정이 트랜잭션에 남지 않는다');
select * from finish();
