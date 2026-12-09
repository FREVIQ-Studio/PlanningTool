-- v0.3: 사용자 삭제(service_role), 기획서 담당자·마감일, 빌드 기간, 캘린더
select no_plan();

select tests.put('admin', tests.create_user('adm_v3', 'admin')::text);
select tests.put('ed', tests.create_user('ed_v3', 'editor')::text);
select tests.put('ed2', tests.create_user('ed2_v3', 'editor')::text);
select tests.put('vw', tests.create_user('vw_v3', 'viewer')::text);

-- ── 권한 ──
select ok(not has_function_privilege('authenticated', 'public.admin_begin_delete_user(uuid, uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.admin_begin_delete_user(uuid, uuid, text)', 'execute'),
  '사용자 삭제 시작은 service_role(Edge Function)만');
select ok(not has_function_privilege('authenticated', 'public.admin_complete_delete_user(uuid, uuid)', 'execute'),
  '사용자 삭제 완료 기록도 service_role만');

-- ── 사용자 삭제 ──
select is(tests.try(format($$select public.admin_begin_delete_user(%L, %L, '퇴사')$$, tests.u('ed'), tests.u('ed2'))), 'PT403',
  '관리자가 아니면 삭제 시작 거부');
select is(tests.try(format($$select public.admin_begin_delete_user(%L, %L, '퇴사')$$, tests.u('admin'), tests.u('admin'))), 'PT422',
  '자기 자신 삭제 거부');
select is(tests.try(format($$select public.admin_begin_delete_user(%L, %L, '')$$, tests.u('admin'), tests.u('ed2'))), 'PT422',
  '사유 없으면 거부');

-- 삭제 대상이 쓴 문서·댓글·담당 이슈를 만든다
select tests.put('doc', tests.val_as(tests.u('ed2'), $$select public.create_document(null, 'dev', '삭제될 사람의 문서', '# 본문')$$));
select tests.val_as(tests.u('ed2'), format($$select public.publish_document(%s, 1, '배포')$$, tests.id('doc')));
select tests.put('rev', (select head_rev_id::text from public.documents where id = tests.id('doc')::bigint));
select tests.put('cmt', tests.val_as(tests.u('ed2'), format($$select public.add_comment('revision', %s, '남는 댓글', 'comment', null, null)$$, tests.id('rev'))));
select tests.put('iss', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"담당 이슈","assignee_id":"%s"}'::jsonb)$$, tests.u('ed2'))));
select is(tests.try_as(tests.u('ed'), format($$select public.update_document_meta_v2('{"id":%s,"assignee_id":"%s"}'::jsonb)$$, tests.id('doc'), tests.u('ed2'))), 'ok',
  'editor는 기획서 담당자를 지정');

select is(tests.try(format($$select public.admin_begin_delete_user(%L, %L, '퇴사')$$, tests.u('admin'), tests.u('ed2'))), 'ok',
  '관리자는 사용자 삭제를 시작');
select is((select status from public.profiles where id = tests.u('ed2')), 'disabled', '삭제 대상은 즉시 접근 차단');
select ok((select deleted_at is not null and display_name like '삭제된 사용자%' from public.profiles where id = tests.u('ed2')),
  '이름은 "삭제된 사용자"로 바뀜');
select is((select created_by_name from public.v_documents where id = tests.id('doc')::bigint), (select display_name from public.profiles where id = tests.u('ed2')),
  '문서는 남고 작성자 표시는 삭제된 사용자');
select is((select count(*)::int from public.comments where id = tests.id('cmt')::bigint and deleted_at is null), 1, '댓글은 남음');
select is((select assignee_id from public.issues where id = tests.id('iss')::bigint), null::uuid, '열린 이슈 담당 해제');
select is((select assignee_id from public.documents where id = tests.id('doc')::bigint), null::uuid, '기획서 담당 해제');
select is((select public.admin_begin_delete_user(tests.u('admin'), tests.u('ed2'), '재시도')->>'already'), 'true',
  '다시 시작하면 같은 결과(Auth 삭제 재시도)');
select is(tests.try_as(tests.u('admin'), format($$select public.set_user_status(%L, 'active', '복구 시도')$$, tests.u('ed2'))), 'PT422',
  '삭제된 사용자는 다시 활성화할 수 없음');
select is(tests.try(format($$delete from auth.users where id = %L$$, tests.u('ed2'))), 'ok', 'Auth 계정을 지워도 프로필 참조가 막지 않음');
select is(tests.try(format($$select public.admin_complete_delete_user(%L, %L)$$, tests.u('admin'), tests.u('ed2'))), 'ok', '삭제 완료 기록');
select is((select count(*)::int from public.change_log where entity_type = 'profile' and entity_id = tests.id('ed2') and action = 'delete_user'), 2,
  '삭제 시작·완료 이력(재시도는 기록 없이 같은 결과)');

-- 관리자 삭제: 다른 관리자는 지울 수 있고, 지워진 관리자는 더 이상 관리자 권한이 없다
select tests.put('admin2', tests.create_user('adm2_v3', 'admin')::text);
select is(tests.try(format($$select public.admin_begin_delete_user(%L, %L, '정리')$$, tests.u('admin2'), tests.u('admin'))), 'ok',
  '다른 관리자가 있으면 관리자도 삭제 가능');
select is(tests.try(format($$select public.admin_begin_delete_user(%L, %L, '정리')$$, tests.u('admin'), tests.u('admin2'))), 'PT403',
  '삭제된 관리자는 더 이상 관리자가 아님');
select is((select count(*)::int from public.profiles where id in (tests.u('admin'), tests.u('admin2')) and role = 'admin' and status = 'active' and deleted_at is null), 1,
  '두 관리자 중 활성 관리자 1명이 남음 (원격 DB의 기존 관리자는 세지 않음)');

-- ── 기획서 담당자·마감일 ──
select tests.put('ed3', tests.create_user('ed3_v3', 'editor')::text);
select tests.put('doc2', tests.val_as(tests.u('ed3'), $$select public.create_document(null, 'dev', '담당 테스트', 'x')$$));
select is(tests.try_as(tests.u('vw'), format($$select public.update_document_meta_v2('{"id":%s,"due_date":"2026-12-20"}'::jsonb)$$, tests.id('doc2'))), 'PT403',
  '뷰어는 담당·마감 변경 불가');
select is(tests.try_as(tests.u('ed3'), format($$select public.update_document_meta_v2('{"id":%s,"title":"x"}'::jsonb)$$, tests.id('doc2'))), 'PT403',
  '허용되지 않은 키 거부');
select is(tests.try_as(tests.u('ed3'), format($$select public.update_document_meta_v2('{"id":%s,"assignee_id":"%s"}'::jsonb)$$, tests.id('doc2'), tests.u('ed2'))), 'PT422',
  '삭제된 사용자는 담당자로 지정 불가');
select is(tests.try_as(tests.u('ed3'), format($$select public.update_document_meta_v2('{"id":%s,"assignee_id":"%s","due_date":"2026-12-20"}'::jsonb)$$, tests.id('doc2'), tests.u('vw'))), 'ok',
  '담당자와 마감일 지정');
select is(tests.val_as(tests.u('vw'), format($$select assignee_name || '|' || due_date from public.v_documents where id = %s$$, tests.id('doc2'))),
  'vw_v3|2026-12-20', 'v_documents 끝에 담당자·마감일 열');
select ok(tests.val_as(tests.u('vw'), $$select (count(*) > 0)::text from public.get_notifications(null, 50) n where n->>'action' = 'set_doc_plan'$$)::boolean,
  '담당자로 지정되면 알림');
select is(tests.count_as(tests.u('vw'), format($$select 1 from public.v_documents where assignee_id = '%s' and deleted_at is null$$, tests.u('vw'))), 1::bigint,
  '내 할 일: 내가 담당인 기획서만 조회');

-- ── 빌드 기간 ──
select tests.put('b1', tests.val_as(tests.u('ed3'), $$select public.create_build('40.0.1', '스프린트')$$));
select is(tests.try_as(tests.u('ed3'), format($$select public.update_build_v2('{"id":%s,"start_date":"2026-12-10","target_date":"2026-12-01"}'::jsonb)$$, tests.id('b1'))), 'PT422',
  '시작일이 목표일보다 늦으면 거부');
select is(tests.try_as(tests.u('ed3'), format($$select public.update_build_v2('{"id":%s,"start_date":"2026-12-01","target_date":"2026-12-24"}'::jsonb)$$, tests.id('b1'))), 'ok',
  '빌드 기간 설정');
select is(tests.try_as(tests.u('vw'), format($$select public.update_build_v2('{"id":%s,"start_date":"2026-12-02"}'::jsonb)$$, tests.id('b1'))), 'PT403',
  '뷰어는 빌드 기간 변경 불가');

-- ── 캘린더 ──
select tests.put('ev', tests.val_as(tests.u('vw'), $$select public.create_calendar_event('{"title":"플레이테스트","start_date":"2026-12-15","end_date":"2026-12-16","color":"amber"}'::jsonb)$$));
select ok(tests.id('ev') is not null, '뷰어도 일정 추가');
select is(tests.try_as(tests.u('vw'), $$select public.create_calendar_event('{"title":"","start_date":"2026-12-15"}'::jsonb)$$), 'PT422', '빈 제목 거부');
select is(tests.try_as(tests.u('vw'), $$select public.create_calendar_event('{"title":"x","start_date":"2026-12-15","end_date":"2026-12-01"}'::jsonb)$$), 'PT422', '종료일이 시작일보다 빠르면 거부');
select is(tests.try_as(tests.u('vw'), $$select public.create_calendar_event('{"title":"x","start_date":"bad"}'::jsonb)$$), 'PT422', '날짜 형식 오류 거부');
select is(tests.try_as(tests.u('vw'), $$select public.create_calendar_event('{"title":"x","start_date":"2026-12-15","owner":"me"}'::jsonb)$$), 'PT403', '모르는 키 거부');
select tests.put('vw2', tests.create_user('vw2_v3', 'viewer')::text);
select is(tests.try_as(tests.u('vw2'), format($$select public.update_calendar_event(%s, '{"title":"남의 일정"}'::jsonb)$$, tests.id('ev'))), 'PT403',
  '뷰어는 남의 일정 변경 불가');
select is(tests.try_as(tests.u('ed3'), format($$select public.update_calendar_event(%s, '{"title":"플레이테스트 2차","end_date":"2026-12-17"}'::jsonb)$$, tests.id('ev'))), 'ok',
  'editor는 일정 변경');
select ok(tests.val_as(tests.u('vw2'), $$select (array_agg(distinct x->>'kind') @> array['build', 'doc_due', 'event'])::text from jsonb_array_elements(public.get_calendar('2026-12-01', '2026-12-31')) x$$)::boolean,
  '캘린더는 빌드 기간·기획서 마감·일정을 함께 보여 줌 (원격 DB의 기존 빌드도 함께 보일 수 있음)');
select tests.val_as(tests.u('ed3'), $$select public.create_issue('{"title":"마감 이슈","due_date":"2026-12-18"}'::jsonb)$$);
select is(tests.val_as(tests.u('vw2'), $$select count(*)::text from jsonb_array_elements(public.get_calendar('2026-12-18', '2026-12-18')) x where x->>'kind' = 'issue_due'$$),
  '1', '이슈 마감도 표시');
select is(tests.try_as(tests.u('vw2'), $$select public.get_calendar('2026-01-01', '2026-12-31')$$), 'PT422', '조회 기간 상한');
select is(tests.try_as(tests.u('vw'), format($$select public.delete_calendar_event(%s)$$, tests.id('ev'))), 'ok', '만든 사람은 일정 삭제');
select is(tests.try_as(null, $$select public.get_calendar('2026-12-01', '2026-12-31')$$), '42501', 'anon은 캘린더 조회 불가');

select * from finish();
