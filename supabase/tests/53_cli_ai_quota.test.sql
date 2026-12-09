-- v0.5.0 CLI S3: AI 쓰기 한도는 트랜잭션 단위 (docs/DESIGN-ai-cli.md 6.3)
select no_plan();
select tests.put('admin', tests.create_user('q_adm', 'admin')::text);
select tests.put('ed', tests.create_user('q_ed', 'editor')::text);
select tests.put('ai', tests.create_user('q_ai', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));

select is(tests.try_as(tests.u('ai'), $$select public.create_build('6.6.1')$$), 'ok', '첫 쓰기');
select is((select count(*)::int from app.ai_write_ticks where uid = tests.u('ai')), 1, '쓰기 1회 집계');
select is(tests.try_as(tests.u('ai'), $$select public.create_build('6.6.2')$$), 'ok', '같은 트랜잭션의 두 번째 쓰기');
select is((select count(*)::int from app.ai_write_ticks where uid = tests.u('ai')), 1, '같은 트랜잭션은 한 번만 센다');
-- 다른 트랜잭션에서 쓴 것처럼 과거 기록을 채운다
insert into app.ai_write_ticks (uid, txid, op, at)
  select tests.u('ai'), -g, 'create_build', now() - interval '10 minutes' from generate_series(1, 120) g;
delete from app.ai_write_ticks where uid = tests.u('ai') and txid = txid_current();
select is(tests.try_as(tests.u('ai'), $$select public.create_build('6.6.3')$$), 'PT429', '시간당 120회를 넘으면 거부');
select is(tests.try_as(tests.u('ai'), $$select public.list_issues('{}'::jsonb, null, 10)$$), 'ok', '읽기는 한도와 무관');
select is(tests.try_as(tests.u('ed'), $$select public.create_build('6.6.4')$$), 'ok', '사람은 한도와 무관');
select * from finish();
