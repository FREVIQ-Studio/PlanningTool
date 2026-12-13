-- 빌드별 플레이테스트 회차 (20261214100101)
select no_plan();
select tests.put('admin', tests.create_user('pt_adm', 'admin')::text);
select tests.put('ed', tests.create_user('pt_ed', 'editor')::text);
select tests.put('ed2', tests.create_user('pt_ed2', 'editor')::text);
select tests.put('vw', tests.create_user('pt_vw', 'viewer')::text);
select tests.put('ai', tests.create_user('pt_ai', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
select tests.put('b', tests.val_as(tests.u('admin'), $$select public.create_build('0.9.1', '플레이테스트', '', null, null)$$));
select tests.put('b2', tests.val_as(tests.u('admin'), $$select public.create_build('0.9.2', '다른 빌드', '', null, null)$$));
select tests.try_as(tests.u('admin'), format('select public.set_build_status(%s, %L, null)', tests.id('b'), 'active'));
select tests.put('i1', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '문 열기', 'dev', 'feature', '', null)$$, tests.id('b'))));
select tests.put('i2', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '패드 조작', 'dev', 'feature', '', null)$$, tests.id('b'))));
select tests.put('ix', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '남의 항목', 'dev', 'feature', '', null)$$, tests.id('b2'))));

-- 시작: 편집자만
select is(tests.try_as(tests.u('vw'), format($$select public.create_playtest('{"build_id":%s}')$$, tests.id('b'))), 'PT403', '뷰어는 회차를 만들 수 없다');
select is(tests.try_as(tests.u('ed'), format($$select public.create_playtest('{"build_id":%s,"items":[{"item_id":%s}]}')$$, tests.id('b'), tests.id('ix'))), 'PT422', '다른 빌드의 항목은 거부');
select is(tests.try_as(tests.u('ed'), format($$select public.create_playtest('{"build_id":%s,"items":[{"title":"  "}]}')$$, tests.id('b'))), 'PT422', '빈 제목 거부');
select tests.put('p1', tests.val_as(tests.u('ed'), format($$select public.create_playtest('{"build_id":%s,"exe_version":"0.9.1-100","items":[{"item_id":%s},{"item_id":%s},{"item_id":%s},{"title":"방 만들기"}]}')$$,
  tests.id('b'), tests.id('i1'), tests.id('i2'), tests.id('i1'))));
select is(tests.val_as(tests.u('vw'), format($$select round || '/' || items_total || '/' || items_unchecked || '/' || exe_version from public.v_playtests where id = %s$$, tests.id('p1'))),
  '1/3/3/0.9.1-100', '1회차, 겹친 항목은 한 번만, 뷰어도 읽는다');
select is((select string_agg(title, ',' order by sort_order) from public.playtest_items where playtest_id = tests.id('p1')::bigint), '문 열기,패드 조작,방 만들기', '고른 순서대로');
select is(tests.try_as(tests.u('ed2'), format($$select public.create_playtest('{"build_id":%s}')$$, tests.id('b'))), 'PT409', '열린 회차는 빌드당 하나');
select tests.put('t1', (select id::text from public.playtest_items where playtest_id = tests.id('p1')::bigint and sort_order = 1));
select tests.put('t2', (select id::text from public.playtest_items where playtest_id = tests.id('p1')::bigint and sort_order = 2));
select tests.put('t3', (select id::text from public.playtest_items where playtest_id = tests.id('p1')::bigint and sort_order = 3));

-- 결과: 회원 누구나
select tests.put('log0', (select count(*)::text from public.change_log));
select is(tests.try_as(tests.u('vw'), format($$select public.set_playtest_results(%s, '[{"id":%s,"result":"fail","note":"호스트만 열림"},{"id":%s,"result":"pass"}]')$$, tests.id('p1'), tests.id('t1'), tests.id('t2'))), 'ok', '뷰어도 결과를 적는다');
select is((select count(*)::text from public.change_log), tests.id('log0')::text, '사람의 결과 입력은 이력에 남기지 않는다');
select is(tests.val_as(tests.u('ed'), format($$select result || '|' || note || '|' || checked_by_name from public.v_playtest_items where id = %s$$, tests.id('t1'))),
  (select 'fail|호스트만 열림|' || display_name from public.profiles where id = tests.u('vw')), '누가 적었는지 남는다');
select is(tests.try_as(tests.u('vw'), format($$select public.set_playtest_results(%s, '[{"id":%s,"result":"maybe"}]')$$, tests.id('p1'), tests.id('t1'))), 'PT422', '모르는 결과 거부');
select is(tests.try_as(tests.u('vw'), format($$select public.set_playtest_results(%s, '[{"id":999999,"result":"pass"}]')$$, tests.id('p1'))), 'PT404', '회차에 없는 항목 거부');
select is(tests.try_as(tests.u('vw'), format($$select public.add_playtest_items(%s, '[{"title":"x"}]')$$, tests.id('p1'))), 'PT403', '항목 추가는 편집자부터');
select is(tests.try_as(tests.u('vw'), format('select public.remove_playtest_item(%s)', tests.id('t3'))), 'PT403', '항목 빼기는 편집자부터');
select is((select status from public.build_items where id = tests.id('i1')::bigint), 'todo', '결과를 적어도 빌드 항목 상태는 그대로');

-- 직접 쓰기 금지
select is(tests.try_as(tests.u('admin'), format('update public.playtests set note = %L where id = %s', 'x', tests.id('p1'))), '42501', '표에 직접 쓸 수 없다');
select is(tests.try_as(tests.u('admin'), format('delete from public.playtest_items where id = %s', tests.id('t1'))), '42501', '항목 표에 직접 쓸 수 없다');
select is(tests.try_as(tests.u('admin'), format($$select app.create_playtest__core('{"build_id":%s}')$$, tests.id('b'))), '42501', '본문 함수는 직접 부를 수 없다');

-- 스크린샷과 피드백
select tests.put('a1', gen_random_uuid()::text);
select tests.put('path', format('playtests/%s/%s.png', tests.id('p1'), tests.id('a1')));
select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', %L, %L, '{"size":512,"mimetype":"image/png"}')$$, tests.id('path'), tests.u('vw'))), 'ok', '뷰어가 스크린샷을 올린다');
select is(tests.try_as(tests.u('ed'), format($$select public.register_playtest_attachment(%s, %L, 'a.png')$$, tests.id('p1'), tests.id('path'))), 'PT403', '남이 올린 파일은 등록할 수 없다');
select is(tests.try_as(tests.u('vw'), format($$select public.register_playtest_attachment(%s, %L, 'a.png')$$, tests.id('p1'), tests.id('path'))), 'ok', '등록');
select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'playtests/%s/%s.html', %L, '{"size":10}')$$, tests.id('p1'), gen_random_uuid(), tests.u('vw'))), '42501', '이미지가 아니면 거부');
select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'playtests/999999/%s.png', %L, '{"size":10}')$$, gen_random_uuid(), tests.u('vw'))), '42501', '없는 회차에는 올릴 수 없다');
select ok(not app.attachment_in_use(a), '아직 어디서도 쓰지 않는 첨부') from public.attachments a where a.id = tests.id('a1')::uuid;
select tests.put('f1', tests.val_as(tests.u('vw'), format($$select public.add_playtest_feedback(%L)$$, jsonb_build_object('playtest_id', tests.id('p1')::bigint, 'playtest_item_id', tests.id('t1')::bigint, 'body', format('왼쪽 문이 닫혀 보임%s![a.png](att:%s)', e'\n', tests.id('a1'))))));
select tests.put('f2', tests.val_as(tests.u('vw'), format($$select public.add_playtest_feedback(%L)$$, jsonb_build_object('playtest_id', tests.id('p1')::bigint, 'body', format('![a.png](att:%s)%s소리가 겹침', tests.id('a1'), e'\n')))));
select ok(app.attachment_in_use(a), '피드백이 가리키면 쓰는 중') from public.attachments a where a.id = tests.id('a1')::uuid;
select is(tests.try_as(tests.u('vw'), format($$select public.add_playtest_feedback('{"playtest_id":%s,"body":"  "}')$$, tests.id('p1'))), 'PT422', '빈 피드백 거부');
select is(tests.try_as(tests.u('ed2'), format('select public.delete_playtest_feedback(%s)', tests.id('f1'))), 'PT403', '남의 피드백은 지울 수 없다');
select is(tests.val_as(tests.u('ed'), format('select feedback_count from public.v_playtests where id = %s', tests.id('p1'))), '2', '피드백 수');

-- 이슈로 올리기
select is(tests.try_as(tests.u('ed'), format($$select public.promote_playtest('{"playtest_item_id":%s}')$$, tests.id('t2'))), 'PT422', '통과 항목은 올릴 수 없다');
select tests.put('iss', (tests.val_as(tests.u('ed'), format($$select public.promote_playtest('{"playtest_item_id":%s}')$$, tests.id('t1')))::jsonb->>'issue_id'));
select is((select title || '|' || type || '|' || build_id || '|' || item_id || '|' || labels[1] from public.issues where id = tests.id('iss')::bigint),
  format('문 열기|bug|%s|%s|플레이테스트', tests.id('b'), tests.id('i1')), '버그 이슈로 빌드·항목에 이어진다');
select ok((select description like '%1회차 (실행 파일 0.9.1-100)%호스트만 열림%왼쪽 문이 닫혀 보임%att:' || tests.id('a1') || '%' from public.issues where id = tests.id('iss')::bigint), '회차·메모·피드백 스크린샷이 설명에 담긴다');
select is((select issue_id::text from public.playtest_feedback where id = tests.id('f1')::bigint), tests.id('iss')::text, '함께 옮긴 피드백도 그 이슈에 이어진다');
select is(tests.val_as(tests.u('vw'), format($$select public.promote_playtest('{"playtest_item_id":%s}')$$, tests.id('t1')))::jsonb, jsonb_build_object('issue_id', tests.id('iss')::bigint, 'created', false), '다시 눌러도 같은 이슈');
select tests.put('iss2', (tests.val_as(tests.u('vw'), format($$select public.promote_playtest('{"feedback_id":%s}')$$, tests.id('f2')))::jsonb->>'issue_id'));
select is((select title || '|' || coalesce(build_id::text, '백로그') from public.issues where id = tests.id('iss2')::bigint), '소리가 겹침|백로그', '뷰어가 올린 항목 없는 피드백은 백로그로(기존 권한 규칙)');
select is(tests.try_as(tests.u('ed'), format($$select public.promote_playtest('{"feedback_id":%s,"issue_id":%s}')$$, tests.id('f2'), tests.id('iss'))), 'ok', '있는 이슈에 잇기');
select is((select issue_id::text from public.playtest_feedback where id = tests.id('f2')::bigint), tests.id('iss')::text, '이은 이슈로 바뀐다');

-- 결과와 이슈는 서로 바꾸지 않는다
select tests.try_as(tests.u('ed'), format($$select public.set_playtest_results(%s, '[{"id":%s,"result":"pass"}]')$$, tests.id('p1'), tests.id('t1')));
select is((select status from public.issues where id = tests.id('iss')::bigint), 'todo', '통과로 바꿔도 이슈는 닫히지 않는다');
select is((select note from public.playtest_items where id = tests.id('t1')::bigint), '호스트만 열림', '메모를 빼고 보내면 그대로 둔다');
select tests.try_as(tests.u('ed'), format($$select public.set_playtest_results(%s, '[{"id":%s,"result":"fail"}]')$$, tests.id('p1'), tests.id('t1')));

-- 다음 회차: 실패·미확인만
select is(tests.try_as(tests.u('ed'), format($$select public.create_playtest('{"build_id":%s,"from_playtest_id":%s,"close_open":true}')$$, tests.id('b2'), tests.id('p1'))), 'PT404', '다른 빌드의 회차는 가져올 수 없다');
select tests.put('p2', tests.val_as(tests.u('ed'), format($$select public.create_playtest('{"build_id":%s,"from_playtest_id":%s,"close_open":true}')$$, tests.id('b'), tests.id('p1'))));
select is((select status from public.playtests where id = tests.id('p1')::bigint), 'closed', '앞 회차는 종료');
select is((select string_agg(title || ':' || result, ',' order by sort_order) from public.playtest_items where playtest_id = tests.id('p2')::bigint), '문 열기:unchecked,방 만들기:unchecked', '실패·미확인만 미확인으로 가져온다');
select is(tests.val_as(tests.u('vw'), format($$select previous_result || '|' || previous_note || '|' || issue_id || '|' || issue_status from public.v_playtest_items where playtest_id = %s and sort_order = 1$$, tests.id('p2'))),
  format('fail|호스트만 열림|%s|todo', tests.id('iss')), '지난 결과와 이어진 이슈가 보인다');
select is(tests.try_as(tests.u('vw'), format($$select public.set_playtest_results(%s, '[{"id":%s,"result":"pass"}]')$$, tests.id('p1'), tests.id('t1'))), 'PT422', '종료된 회차의 결과는 바꿀 수 없다');
select is(tests.try_as(tests.u('ed'), format($$select public.update_playtest(%s, '{"status":"open"}')$$, tests.id('p1'))), 'PT409', '다른 회차가 열려 있으면 다시 열 수 없다');
select is(tests.try_as(tests.u('vw'), format($$select public.update_playtest(%s, '{"status":"closed"}')$$, tests.id('p2'))), 'PT403', '뷰어는 종료할 수 없다');

-- AI: 능력과 이력
select is(tests.try_as(tests.u('ai'), format($$select public.set_playtest_results(%s, '[{"id":%s,"result":"fail"}]')$$, tests.id('p2'), (select id from public.playtest_items where playtest_id = tests.id('p2')::bigint and sort_order = 2))), 'ok', 'AI가 결과를 적는다');
select is((select actor_id::text || '|' || entity_type || '|' || (data->>'playtest') from public.change_log order by id desc limit 1), tests.u('ai')::text || '|build|results', 'AI가 한 것은 이력에 남는다');
delete from public.ai_grants where ai_user = tests.u('ai') and capability = 'build.write';
select is(tests.try_as(tests.u('ai'), format($$select public.add_playtest_items(%s, '[{"title":"x"}]')$$, tests.id('p2'))), 'PT403', 'build.write가 없으면 항목을 넣지 못한다');
select is(tests.try_as(tests.u('ai'), format('select public.delete_playtest(%s, %L)', tests.id('p2'), 'AI 삭제 시험')), 'PT403', 'AI는 남의 회차를 지우지 못한다');

-- 완료된 빌드는 읽기만
select tests.try_as(tests.u('ed'), format($$select public.update_playtest(%s, '{"status":"closed"}')$$, tests.id('p2')));
select tests.put('before', (select string_agg(id || ':' || result || ':' || coalesce(issue_id::text, ''), ',' order by id) from public.playtest_items));
update public.builds set status = 'done' where id = tests.id('b')::bigint;
select is(tests.try_as(tests.u('admin'), format($$select public.create_playtest('{"build_id":%s}')$$, tests.id('b'))), 'PT422', '완료된 빌드에는 회차를 만들 수 없다');
select is(tests.try_as(tests.u('admin'), format($$select public.update_playtest(%s, '{"status":"open"}')$$, tests.id('p2'))), 'PT422', '완료된 빌드의 회차는 다시 열 수 없다');
select is(tests.try_as(tests.u('admin'), format($$select public.promote_playtest('{"playtest_item_id":%s,"new_issue":true}')$$, tests.id('t1'))), 'PT422', '완료된 빌드에서는 이슈로 올리지 못한다');
select is(tests.try_as(tests.u('admin'), format('select public.delete_playtest(%s, %L)', tests.id('p2'), '완료 뒤 삭제')), 'PT422', '완료된 빌드의 회차는 지울 수 없다');
select is(tests.try_as(tests.u('vw'), format('select public.delete_playtest_feedback(%s)', tests.id('f1'))), 'PT422', '완료된 빌드의 피드백은 지울 수 없다');
select is((select string_agg(id || ':' || result || ':' || coalesce(issue_id::text, ''), ',' order by id) from public.playtest_items), tests.id('before')::text, '결과는 그대로');

-- 빌드 삭제: 회차는 함께 지워지고, 옮긴 이슈가 쓰는 첨부 행은 남는다
update public.builds set status = 'active' where id = tests.id('b')::bigint;
select is(tests.try_as(tests.u('admin'), format('select public.delete_playtest(%s, %L)', tests.id('p2'), '잘못 만듦')), 'ok', '관리자가 회차를 지운다');
select is(tests.val_as(tests.u('vw'), format('select count(*) from public.v_playtests where build_id = %s', tests.id('b'))), '1', '지운 회차는 보이지 않는다');
select is(tests.val_as(tests.u('ed'), format($$select public.create_playtest('{"build_id":%s,"items":[{"title":"다시"}]}')$$, tests.id('b')))::bigint > 0, true, '지운 뒤 새 회차');
select is((select max(round) from public.playtests where build_id = tests.id('b')::bigint), 3, '지운 회차 번호는 다시 쓰지 않는다');
select is(tests.try_as(tests.u('admin'), format('select public.delete_build_v2(%s, %L)', tests.id('b'), '빌드 삭제 시험')), 'ok', '빌드 삭제가 막히지 않는다');
select is((select count(*)::int from public.playtests where build_id = tests.id('b')::bigint), 0, '회차도 함께 지워진다');
select is((select count(*)::int from public.attachments where id = tests.id('a1')::uuid), 1, '첨부 행은 남아 정리 대상이 된다');

select is(tests.try_as(null, 'select * from public.v_playtests'), '42501', '로그인하지 않으면 볼 수 없다');
select * from finish();
