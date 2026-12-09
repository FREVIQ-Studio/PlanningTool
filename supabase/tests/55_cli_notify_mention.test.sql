-- v0.5.0 CLI S2: 댓글에서 명시적으로 멘션된 AI만 알림을 받는다 (docs/DESIGN-ai-cli.md 5.4, 9장)
select no_plan();
select tests.put('admin', tests.create_user('n_adm', 'admin')::text);
select tests.put('ed', tests.create_user('n_ed', 'editor')::text);
select tests.put('ai', tests.create_user('n_ai', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
select tests.put('issue', tests.val_as(tests.u('ai'), $$select public.create_issue('{"title":"AI 보고 이슈"}'::jsonb)$$));

select tests.put('c1', tests.val_as(tests.u('ed'), format($$select public.add_comment('issue', %s, '멘션 없음', 'comment', null, null)$$, tests.id('issue'))));
select ok(not ((select data->'audience' from public.change_log where entity_type = 'comment' and entity_id = tests.id('c1')) @> to_jsonb(array[tests.u('ai')])),
  '멘션하지 않으면 AI(보고자)는 받지 않는다');
select tests.put('c2', tests.val_as(tests.u('ed'), format($$select public.add_comment('issue', %s, %L, 'comment', null, null)$$, tests.id('issue'), format('@[에이전트](%s) 확인 부탁', tests.u('ai')))));
select ok((select data->'audience' from public.change_log where entity_type = 'comment' and entity_id = tests.id('c2')) @> to_jsonb(array[tests.u('ai')]),
  '명시적으로 멘션된 AI는 받는다');
select is(tests.val_as(tests.u('ai'), $$select count(*)::text from public.get_notifications_v2(0, 50)$$), '1', 'AI 알림함에 멘션 1건');
select is(tests.try_as(tests.u('ai'), format($$select public.mark_notifications_seen(%s)$$, (select id from public.change_log where entity_type = 'comment' and entity_id = tests.id('c2')))), 'ok', 'AI가 알림을 읽음 처리');
select ok(not ((select data->'audience' from public.change_log where entity_type = 'issue' and action = 'issue_create' and entity_id = tests.id('issue')::text) @> to_jsonb(array[tests.u('ai')])),
  'AI가 보고한 이슈의 알림 대상에 AI는 없다');
select * from finish();
