-- v0.3.1: Windows 알림 — 알림 종류(kind), 새 알림 조회(get_notifications_v2), 사용자별 설정
select no_plan();

select tests.put('a', tests.create_user('a_dn', 'editor')::text);
select tests.put('b', tests.create_user('b_dn', 'editor')::text);
select tests.put('c', tests.create_user('c_dn', 'viewer')::text);

-- ── 권한 ──
select ok(not has_function_privilege('anon', 'public.get_notifications_v2(bigint, integer)', 'execute')
  and not has_function_privilege('anon', 'public.get_my_notification_prefs()', 'execute')
  and not has_function_privilege('anon', 'public.save_my_notification_prefs(jsonb)', 'execute'), 'anon은 알림 RPC 불가');
select ok(has_function_privilege('authenticated', 'public.get_notifications_v2(bigint, integer)', 'execute')
  and has_function_privilege('authenticated', 'public.save_my_notification_prefs(jsonb)', 'execute'), '로그인 사용자는 알림 RPC 사용');
select ok(not has_function_privilege('authenticated', 'app.notification_kind(public.change_log, uuid)', 'execute'), '종류 판정 함수는 직접 못 부름');
select is(tests.try_as(tests.u('b'), $$update public.notification_state set desktop_prefs = '{}'$$), '42501', '설정 표에 직접 쓰지 못함');

-- ── 알림 만들기 ──
select tests.put('doc', tests.val_as(tests.u('a'), $$select public.create_document(null, 'dev', '토스트 문서', 'x')$$));
select tests.put('rev', (select head_rev_id::text from public.documents where id = tests.id('doc')::bigint));
select tests.put('start', (select coalesce(max(id), 0)::text from public.change_log));
-- 담당 지정
select tests.val_as(tests.u('a'), format($$select public.update_document_meta_v2('{"id":%s,"assignee_id":"%s"}'::jsonb)$$, tests.id('doc'), tests.u('b')));
-- 마감일만 변경
select tests.val_as(tests.u('a'), format($$select public.update_document_meta_v2('{"id":%s,"due_date":"2026-12-24"}'::jsonb)$$, tests.id('doc')));
-- 멘션 댓글과 그냥 댓글
select tests.val_as(tests.u('a'), format($$select public.add_comment('revision',%s,'@[b_dn](%s) 봐 주세요','comment',null,null)$$, tests.id('rev'), tests.u('b')));
select tests.val_as(tests.u('c'), format($$select public.add_comment('revision',%s,'그냥 의견','comment',null,null)$$, tests.id('rev')));
-- 이슈 담당 지정, 마감 변경, 상태 외 변경
select tests.put('iss', tests.val_as(tests.u('a'), format($$select public.create_issue('{"title":"토스트 이슈","assignee_id":"%s"}'::jsonb)$$, tests.u('b'))));
select tests.val_as(tests.u('a'), format($$select public.update_issue(%s, 1, '{"due_date":"2026-12-30"}'::jsonb)$$, tests.id('iss')));
select tests.val_as(tests.u('a'), format($$select public.update_issue(%s, 2, '{"title":"토스트 이슈 2"}'::jsonb)$$, tests.id('iss')));

select is(tests.val_as(tests.u('b'), format($$select string_agg(n->>'kind', ',' order by (n->>'id')::bigint)
    from public.get_notifications_v2(%s, 50) n$$, tests.id('start'))),
  'assign,mention,assign,schedule,issue', 'b가 받는 알림 종류가 순서대로 맞음(마감만 바뀐 기획서·남의 문서 댓글은 기존 규칙대로 받지 않음)');
select is(tests.val_as(tests.u('b'), format($$select count(*)::text from public.get_notifications_v2(%s, 50) n
    where n ? 'path' and n ? 'seen' and n ? 'summary' and n ? 'actor_name'$$, tests.id('start'))), '5', 'v1과 같은 열에 kind만 더함');
select is(tests.val_as(tests.u('b'), $$select (select count(*) from public.get_notifications_v2(null, 100))::text$$),
  tests.val_as(tests.u('b'), $$select (select count(*) from public.get_notifications(null, 100))::text$$), 'p_after가 null이면 v1과 같은 범위');
select is(tests.count_as(tests.u('b'), format($$select * from public.get_notifications_v2(%s, 2)$$, tests.id('start'))), 2::bigint, '개수 제한');
select is(tests.val_as(tests.u('b'), format($$select min((n->>'id')::bigint) > %s from public.get_notifications_v2(%s, 2) n$$, tests.id('start'), tests.id('start'))),
  'true', 'p_after보다 새 알림만');
select is(tests.val_as(tests.u('a'), format($$select string_agg(n->>'kind', ',' order by (n->>'id')::bigint)
    from public.get_notifications_v2(%s, 50) n where n->>'entity_type' = 'comment'$$, tests.id('start'))), 'comment', '문서 작성자는 남의 댓글을 comment로 받음(멘션 아님)');
-- 담당자에게 마감일만 바꾸면 기획서 일정 알림
select tests.val_as(tests.u('b'), format($$select public.update_document_meta_v2('{"id":%s,"assignee_id":"%s"}'::jsonb)$$, tests.id('doc'), tests.u('c')));
select tests.put('mid', (select max(id)::text from public.change_log));
select is(tests.val_as(tests.u('c'), format($$select string_agg(n->>'kind', ',') from public.get_notifications_v2(%s, 50) n$$, tests.put('mid0', (tests.id('mid')::bigint - 1)::text))),
  'assign', '새 담당자는 assign');

-- ── 설정 ──
select is(tests.val_as(tests.u('b'), $$select public.get_my_notification_prefs()::text$$), '{}', '처음에는 빈 설정');
select is(tests.try_as(tests.u('b'), $$select public.save_my_notification_prefs('{"enabled":true,"kinds":{"comment":false}}'::jsonb)$$), 'ok', '설정 저장');
select is(tests.val_as(tests.u('b'), $$select public.get_my_notification_prefs()->'kinds'->>'comment'$$), 'false', '저장한 설정 읽기');
select is(tests.val_as(tests.u('a'), $$select public.get_my_notification_prefs()::text$$), '{}', '설정은 사용자별');
select is(tests.try_as(tests.u('b'), $$select public.save_my_notification_prefs('{"enabled":"yes"}'::jsonb)$$), 'PT422', '잘못된 값 거부');
select is(tests.try_as(tests.u('b'), $$select public.save_my_notification_prefs('{"kinds":{"spam":true}}'::jsonb)$$), 'PT422', '모르는 종류 거부');
select is(tests.try_as(tests.u('b'), $$select public.save_my_notification_prefs('{"x":1}'::jsonb)$$), 'PT422', '모르는 키 거부');
select is(tests.try_as(tests.u('c'), $$select public.save_my_notification_prefs('{"enabled":false}'::jsonb)$$), 'ok', '뷰어도 자기 설정 저장');
select tests.put('seen', tests.val_as(tests.u('b'), $$select n->>'id' from public.get_notifications(null, 1) n$$));
select is(tests.try_as(tests.u('b'), format($$select public.mark_notifications_seen(%s)$$, tests.id('seen'))), 'ok', '읽음 처리는 그대로');
select is(tests.val_as(tests.u('b'), $$select public.get_my_notification_prefs()->>'enabled'$$), 'true', '읽음 처리가 설정을 지우지 않음');
select is(tests.val_as(tests.u('b'), format($$select bool_and((n->>'seen')::boolean)::text from public.get_notifications_v2(%s, 50) n$$, tests.id('start'))), 'true',
  '읽음 표시도 v1과 같음');
select is(tests.try_as(null, $$select public.get_my_notification_prefs()$$), '42501', 'anon 실행 거부');

select * from finish();
