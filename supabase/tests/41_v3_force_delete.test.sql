-- v0.3: 연관이 있어도 지우는 *_v2 삭제와 영향 조회. 기존 delete_* 거부 규칙은 그대로다.
select no_plan();

select tests.put('admin', tests.create_user('adm_fd', 'admin')::text);
select tests.put('ed', tests.create_user('ed_fd', 'editor')::text);
select tests.put('ed2', tests.create_user('ed2_fd', 'editor')::text);
select tests.put('vw', tests.create_user('vw_fd', 'viewer')::text);

-- 준비: 확정본이 있는 기획서, 하위 기획서, 항목 연결(진행 빌드·완료 빌드), 이슈 연결
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '연결된 기획서', '# 본문')$$));
select tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 1, '배포')$$, tests.id('doc')));
select tests.put('child', tests.val_as(tests.u('ed2'), format($$select public.create_document(%s, 'dev', '하위', 'x')$$, tests.id('doc'))));
select tests.put('b_live', tests.val_as(tests.u('ed'), $$select public.create_build('41.0.1', '진행')$$));
select tests.put('b_done', tests.val_as(tests.u('ed'), $$select public.create_build('41.0.2', '완료')$$));
select tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'active')$$, tests.id('b_live')));
select tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'active')$$, tests.id('b_done')));
select tests.put('it_live', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '진행 항목', 'dev', 'feature', '', %s)$$, tests.id('b_live'), tests.id('doc'))));
select tests.put('it_done', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '완료 항목', 'dev', 'feature', '', %s)$$, tests.id('b_done'), tests.id('doc'))));
select tests.put('iss', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"연결 이슈","build_id":%s,"item_id":%s}'::jsonb)$$, tests.id('b_live'), tests.id('it_live'))));
select tests.try_as(tests.u('ed'), format($$select public.link_issue_spec(%s, 1, %s)$$, tests.id('iss'), tests.id('doc')));
update public.builds set status = 'done', first_done_at = now(), closed_at = now() where id = tests.id('b_done')::bigint;
select is((select status from public.builds where id = tests.id('b_done')::bigint), 'done', '준비: 완료 빌드');

-- 영향 조회
select is(tests.val_as(tests.u('vw'), format($$select public.get_delete_impact('document', %s)->>'items'$$, tests.id('doc'))), '2', '영향 조회: 연결 항목 2개');
select is(tests.val_as(tests.u('vw'), format($$select public.get_delete_impact('document', %s)->>'issue_links'$$, tests.id('doc'))), '1', '영향 조회: 이슈 연결 1개');
select is(tests.val_as(tests.u('vw'), format($$select public.get_delete_impact('document', %s)->>'children'$$, tests.id('doc'))), '1', '영향 조회: 하위 기획서 1개');
select is(tests.try_as(tests.u('vw'), $$select public.get_delete_impact('nope', 1)$$), 'PT422', '모르는 대상 거부');

-- 기존 RPC는 그대로 거부(구버전 앱 호환)
select is(tests.try_as(tests.u('ed'), format($$select public.delete_document(%s, '정리')$$, tests.id('doc'))), 'PT422', 'v1 delete_document는 연결 때문에 거부 유지');

-- 기획서: 권한 규칙 유지(작성자 또는 관리자)
select is(tests.try_as(tests.u('ed2'), format($$select public.delete_document_v2(%s, '정리')$$, tests.id('doc'))), 'PT403', '남의 기획서는 editor가 지울 수 없음');
select is(tests.try_as(tests.u('vw'), format($$select public.delete_document_v2(%s, '정리')$$, tests.id('doc'))), 'PT403', '뷰어는 삭제 불가');
select is(tests.try_as(tests.u('ed'), format($$select public.delete_document_v2(%s, '정리')$$, tests.id('doc'))), 'ok', '작성자는 연결이 있어도 삭제');
select ok((select deleted_at is not null from public.documents where id = tests.id('doc')::bigint), '기획서는 소프트 삭제');
select is((select document_id from public.build_items where id = tests.id('it_live')::bigint), null::bigint, '진행 빌드 항목 연결은 끊김');
select is((select document_id from public.build_items where id = tests.id('it_done')::bigint), tests.id('doc')::bigint, '완료 빌드 항목 고정은 기록으로 유지');
select is((select count(*)::int from public.issue_spec_links where document_id = tests.id('doc')::bigint), 0, '이슈의 기획서 연결 삭제');
select is((select parent_id from public.documents where id = tests.id('child')::bigint), null::bigint, '하위 기획서는 한 단계 위로');
select ok((select deleted_at is null from public.documents where id = tests.id('child')::bigint), '하위 기획서는 남음');
select is((select count(*)::int from public.doc_revisions where document_id = tests.id('doc')::bigint), 1, '리비전은 지우지 않음');

-- 항목: editor는 상태 규칙 유지, 관리자는 완료 빌드·완료 항목도 삭제
select is(tests.try_as(tests.u('ed'), format($$select public.delete_item_v2(%s, '정리')$$, tests.id('it_done'))), 'PT422', 'editor는 완료 빌드 항목 삭제 불가(동결 규칙 유지)');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_item(%s, '정리')$$, tests.id('it_done'))), 'PT422', 'v1 delete_item은 완료 빌드에서 관리자도 거부 유지');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_item_v2(%s, '정리')$$, tests.id('it_done'))), 'ok', '관리자는 완료 빌드 항목도 삭제');
select is((select count(*)::int from public.build_items where id = tests.id('it_done')::bigint), 0, '항목이 지워짐');
select is(tests.try_as(tests.u('ed'), format($$select public.delete_item_v2(%s, '정리')$$, tests.id('it_live'))), 'ok', 'editor는 진행 전 항목을 연결 이슈가 있어도 삭제');
select is((select item_id from public.issues where id = tests.id('iss')::bigint), null::bigint, '이슈의 항목 연결 해제');

-- 이관 사슬: 출처 항목을 지우면 이관된 항목의 출처 표시를 끊는다
select tests.put('b_a', tests.val_as(tests.u('ed'), $$select public.create_build('41.1.0', 'A')$$));
select tests.put('b_b', tests.val_as(tests.u('ed'), $$select public.create_build('41.1.1', 'B')$$));
select tests.put('it_src', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '이관 출처', 'dev', 'feature', '', null)$$, tests.id('b_a'))));
select tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, array[%s], false, '연기')$$, tests.id('b_a'), tests.id('b_b'), tests.id('it_src')));
select tests.put('it_dst', (select id::text from public.build_items where carried_from_item_id = tests.id('it_src')::bigint));
select is(tests.try_as(tests.u('admin'), format($$select public.delete_item(%s, '정리')$$, tests.id('it_src'))), 'PT422', 'v1은 이관 기록 때문에 거부');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_item_v2(%s, '정리')$$, tests.id('it_src'))), 'ok', 'v2 관리자는 이관 기록이 있어도 삭제');
select is((select carried_from_item_id from public.build_items where id = tests.id('it_dst')::bigint), null::bigint, '이관된 항목의 출처 표시 끊김');

-- 카테고리: 항목은 카테고리 없음으로
select tests.put('cat', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '전투')$$, tests.id('b_b'))));
select tests.put('it_cat', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, %s, '카테고리 항목', 'dev', 'feature', '', null)$$, tests.id('b_b'), tests.id('cat'))));
select is(tests.try_as(tests.u('ed'), format($$select public.delete_category(%s)$$, tests.id('cat'))), 'PT422', 'v1은 항목 있는 카테고리 거부');
select is(tests.try_as(tests.u('ed'), format($$select public.delete_category_v2(%s)$$, tests.id('cat'))), 'ok', 'v2는 항목이 있어도 삭제');
select is((select category_id from public.build_items where id = tests.id('it_cat')::bigint), null::bigint, '항목은 카테고리 없음으로');

-- 빌드: 관리자만, 완료 이력·항목·이슈가 있어도 삭제. 이슈는 백로그로.
select tests.put('iss_b', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"빌드 이슈","build_id":%s,"item_id":%s}'::jsonb)$$, tests.id('b_b'), tests.id('it_cat'))));
select tests.put('iss_done_b', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"완료빌드 이슈","build_id":%s}'::jsonb)$$, tests.id('b_a'))));
select tests.put('ev', tests.val_as(tests.u('ed'), format($$select public.create_calendar_event('{"title":"빌드 일정","start_date":"2026-12-10","build_id":%s}'::jsonb)$$, tests.id('b_b'))));
select is(tests.try_as(tests.u('ed'), format($$select public.delete_build_v2(%s, '정리')$$, tests.id('b_b'))), 'PT403', 'editor는 빌드 삭제 불가');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_build(%s)$$, tests.id('b_b'))), 'PT422', 'v1은 항목 있는 빌드 거부');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_build_v2(%s, '정리')$$, tests.id('b_b'))), 'ok', '관리자는 항목·이슈가 있어도 빌드 삭제');
select is((select count(*)::int from public.builds where id = tests.id('b_b')::bigint), 0, '빌드가 지워짐');
select is((select build_id::text || '/' || coalesce(item_id::text, 'null') from public.issues where id = tests.id('iss_b')::bigint), null, '이슈는 백로그로(빌드·항목 연결 해제)');
select is((select deleted_at from public.issues where id = tests.id('iss_b')::bigint), null::timestamptz, '이슈 자체는 남음');
select is((select build_id from public.calendar_events where id = tests.id('ev')::bigint), null::bigint, '일정의 빌드 연결 해제');
update public.builds set status = 'done', first_done_at = now(), closed_at = now() where id = tests.id('b_a')::bigint;
select is((select status from public.builds where id = tests.id('b_a')::bigint), 'done', '준비: 완료된 빌드 A');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_build_v2(%s, '정리')$$, tests.id('b_a'))), 'ok', '완료 이력이 있는 빌드도 관리자는 삭제');

-- 이슈: 뷰어 권한 규칙 유지, 관리자는 동결 빌드 이슈도 삭제
select tests.put('b_c', tests.val_as(tests.u('ed'), $$select public.create_build('41.2.0', 'C')$$));
select tests.try_as(tests.u('ed'), format($$select public.set_build_status(%s, 'active')$$, tests.id('b_c')));
select tests.put('iss_c', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"완료될 이슈","build_id":%s}'::jsonb)$$, tests.id('b_c'))));
select tests.try_as(tests.u('ed'), format($$select public.move_issue(%s, 1, 'done')$$, tests.id('iss_c')));
update public.builds set status = 'done', first_done_at = now(), closed_at = now() where id = tests.id('b_c')::bigint;
select is(tests.try_as(tests.u('vw'), format($$select public.delete_issue_v2(%s, '정리')$$, tests.id('iss_c'))), 'PT422', '뷰어는 동결 빌드 이슈 삭제 불가');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_issue(%s, 2, '정리')$$, tests.id('iss_c'))), 'PT422', 'v1은 동결 빌드 이슈를 관리자도 거부');
select is(tests.try_as(tests.u('admin'), format($$select public.delete_issue_v2(%s, '정리')$$, tests.id('iss_c'))), 'ok', '관리자는 동결 빌드 이슈도 삭제');
select ok((select deleted_at is not null from public.issues where id = tests.id('iss_c')::bigint), '이슈 소프트 삭제');
select tests.put('iss_v', tests.val_as(tests.u('vw'), $$select public.create_issue('{"title":"뷰어 이슈"}'::jsonb)$$));
select is(tests.try_as(tests.u('vw'), format($$select public.delete_issue_v2(%s, '정리')$$, tests.id('iss_v'))), 'ok', '뷰어는 본인 보고 todo 이슈 삭제');

-- 강제 모드는 함수 밖으로 새지 않는다
select is(current_setting('app.force_delete', true), 'off', '강제 모드는 끝나면 꺼짐');
select ok(not has_function_privilege('authenticated', 'app.set_force_mode(boolean)', 'execute'), '클라이언트는 강제 모드를 켤 수 없음');

select * from finish();
