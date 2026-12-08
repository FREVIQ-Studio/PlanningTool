-- DESIGN-v2 7.5: 빌드 동결·완료·삭제·이관 훅 및 close_build_v2 (레인 B)
select no_plan();

select tests.put('admin', tests.create_user('adm_h', 'admin')::text);
select tests.put('ed', tests.create_user('ed_h', 'editor')::text);

select tests.put('b1', tests.val_as(tests.u('ed'), $$select public.create_build('20.0.1', '빌드1')$$));
select tests.put('b2', tests.val_as(tests.u('ed'), $$select public.create_build('20.0.2', '빌드2')$$));
select tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'active')$$, tests.id('b1')));
select tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'active')$$, tests.id('b2')));

select tests.put('it1', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '이관항목', 'dev', 'feature', '', null)$$, tests.id('b1'))));
select tests.put('it_del', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '삭제항목', 'dev', 'feature', '', null)$$, tests.id('b1'))));

select tests.put('iss_open', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"미완료 이슈","build_id":%s,"item_id":%s}'::jsonb)$$, tests.id('b1'), tests.id('it1'))));
select tests.put('iss_done', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"완료 이슈","build_id":%s,"item_id":%s}'::jsonb)$$, tests.id('b1'), tests.id('it1'))));
select tests.try_as(tests.u('ed'), format($$select public.move_issue(%s, 1, 'done')$$, tests.id('iss_done')));
select tests.put('iss_del_it', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"삭제항목 이슈","build_id":%s,"item_id":%s}'::jsonb)$$, tests.id('b1'), tests.id('it_del'))));

-- 1. on_item_deleting: 항목 삭제 시 연결 이슈의 item_id가 null로 변경
select is(tests.try_as(tests.u('ed'), format($$select public.delete_item(%s, '불필요')$$, tests.id('it_del'))), 'ok', '항목 삭제 성공');
select is((select item_id from public.issues where id = tests.id('iss_del_it')::bigint), null::bigint, '항목 삭제 후 이슈 item_id null 처리');

-- 2. on_items_carried: 항목 이관 시 미완료 이슈만 새 항목·새 빌드로 이동, 완료 이슈는 잔류
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, array[%s], false, '일정 연기')$$, tests.id('b1'), tests.id('b2'), tests.id('it1'))), 'ok', '항목 이관 성공');
select is((select build_id from public.issues where id = tests.id('iss_open')::bigint), tests.id('b2')::bigint, '미완료 이슈는 대상 빌드로 이동');
select ok((select item_id <> tests.id('it1')::bigint and item_id is not null from public.issues where id = tests.id('iss_open')::bigint), '미완료 이슈는 새 항목에 연결');
select is((select build_id from public.issues where id = tests.id('iss_done')::bigint), tests.id('b1')::bigint, '완료 이슈는 기존 빌드에 남음');

-- 3. check_build_close: 미완료 이슈(iss_del_it)가 남으면 v1 set_build_status('done')은 PT409 거부
select is(tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'done', '완료 시도')$$, tests.id('b1'))), 'PT409', '미완료 이슈가 있으면 구버전 완료 차단(PT409)');

-- 4. close_build_v2: 미완료 이슈를 백로그(또는 다음 빌드)로 옮기고 원자적 완료
select is(tests.try_as(tests.u('ed'), format($$select public.close_build_v2(%s, 'done', '스프린트 종료', 'backlog', null)$$, tests.id('b1'))), 'ok', 'close_build_v2 원자적 완료');
select is((select status from public.builds where id = tests.id('b1')::bigint), 'done', '빌드 완료 상태 전환');
select is((select build_id from public.issues where id = tests.id('iss_del_it')::bigint), null::bigint, '미완료 이슈 백로그 이동 완료');

-- 5. 동결 빌드(b1)의 이슈 수정/생성 거부
select is(tests.try_as(tests.u('admin'), format($$select public.create_issue('{"title":"동결빌드","build_id":%s}'::jsonb)$$, tests.id('b1'))), 'PT422', '완료 빌드에 관리자도 이슈 생성 불가');
select is(tests.try_as(tests.u('admin'), format($$select public.move_issue(%s, 2, 'todo')$$, tests.id('iss_done'))), 'PT422', '완료 빌드의 이슈는 관리자도 수정 불가');

-- 6. check_build_delete: 이슈가 있는 빈 빌드 삭제 거부
select tests.put('b3', tests.val_as(tests.u('ed'), $$select public.create_build('20.0.3', '삭제테스트')$$));
select tests.put('iss_b3', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"삭제막기","build_id":%s}'::jsonb)$$, tests.id('b3'))));
select is(tests.try_as(tests.u('admin'), format($$select public.delete_build(%s)$$, tests.id('b3'))), 'PT422', '이슈가 있는 빌드 삭제 거부');

select * from finish();
