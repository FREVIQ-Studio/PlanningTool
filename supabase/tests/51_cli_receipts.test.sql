-- v0.5.0 CLI S1: 요청 영수증, via 기록 (docs/DESIGN-ai-cli.md 4.7, 5.6)
select no_plan();
select tests.put('ed', tests.create_user('r_ed', 'editor')::text);

select set_config('request.headers', '{"x-pt-request-id":"11111111-2222-4333-8444-555555555555","x-pt-input-hash":"abc123","x-pt-client":"planningtool-cli/0.5.0; via=cli; agent=test"}', true);
select is(tests.try_as(tests.u('ed'), $$select public.create_build('8.8.1')$$), 'ok', '첫 요청 성공');
select is((select data->>'via' from public.change_log where actor_id = tests.u('ed') order by id desc limit 1),
  'planningtool-cli/0.5.0; via=cli; agent=test', 'change_log에 via 기록');
select is((select entity_type || ':' || op from app.request_receipts where actor_id = tests.u('ed')), 'build:create_build', '영수증에 작업·대상 기록');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('8.8.1')$$), 'PT409', '같은 요청 재시도는 PT409');
select is(tests.last_error(), '이미 처리한 요청입니다.', '중복 요청으로 알린다');
select is((select count(*)::int from public.builds where name = '8.8.1'), 1, '재시도로 빌드가 하나 더 생기지 않는다');

select set_config('request.headers', '{"x-pt-request-id":"11111111-2222-4333-8444-555555555555","x-pt-input-hash":"def456"}', true);
select is(tests.try_as(tests.u('ed'), $$select public.create_build('8.8.2')$$), 'PT409', '같은 요청 ID, 다른 입력');
select is(tests.last_error(), '같은 요청 ID로 다른 작업을 보냈습니다.', '요청 ID 재사용으로 알린다');

select set_config('request.headers', '{"x-pt-request-id":"not-a-uuid"}', true);
select is(tests.try_as(tests.u('ed'), $$select public.create_build('8.8.3')$$), 'PT422', '잘못된 요청 ID 거부');

-- 실패한 요청은 영수증을 남기지 않는다 → 같은 ID로 다시 시도할 수 있다
select set_config('request.headers', '{"x-pt-request-id":"22222222-2222-4333-8444-555555555555"}', true);
select is(tests.try_as(tests.u('ed'), $$select public.create_build('8.8.1')$$), 'PT409', '이름 중복으로 실패');
select is((select count(*)::int from app.request_receipts where request_id = '22222222-2222-4333-8444-555555555555'), 0, '실패한 요청은 영수증이 없다');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('8.8.4')$$), 'ok', '같은 ID로 다시 성공');

-- 헤더 없는 요청(0.4.0 앱)은 영수증·via 없이 그대로 동작
select set_config('request.headers', '', true);
select is(tests.try_as(tests.u('ed'), $$select public.create_build('8.8.5')$$), 'ok', '헤더 없는 요청');
select ok((select data->'via' is null from public.change_log where actor_id = tests.u('ed') order by id desc limit 1), '헤더가 없으면 via 없음');

-- 클라이언트는 영수증·집계 표를 볼 수 없다
select is(tests.try_as(tests.u('ed'), $$select * from app.request_receipts$$), '42501', '영수증 표 직접 접근 거부');

select * from finish();
