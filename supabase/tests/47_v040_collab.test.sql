-- v0.4.0: 리비전 검토, 내 할 일, 기획서→이슈, 열람 명단, 이슈 첨부, search_v2, 이슈 선후행
select no_plan();

select tests.put('ed', tests.create_user('ed_v4', 'editor')::text);
select tests.put('dev', tests.create_user('dev_v4', 'editor')::text);
select tests.put('vw', tests.create_user('vw_v4', 'viewer')::text);
update public.profiles set discipline = 'dev' where id = tests.u('dev');
update public.profiles set discipline = 'art3d' where id = tests.u('vw');

-- ── 권한 ──
select ok(not has_function_privilege('anon', 'public.request_revision_review(jsonb)', 'execute'), 'anon은 검토 요청 불가');
select ok(not has_function_privilege('authenticated', 'app.attachment_in_use(public.attachments)', 'execute'), '첨부 사용 판정은 직접 못 부름');
select ok(not has_function_privilege('authenticated', 'app.check_dependency_access(bigint, bigint, uuid)', 'execute'), '선후행 권한 검사는 직접 못 부름');
select is(tests.try_as(tests.u('ed'), $$insert into public.revision_reviews (revision_id, document_id, reviewer_id, requested_by) values (1, 1, auth.uid(), auth.uid())$$),
  '42501', '검토 표에 직접 쓰지 못함');
select is(tests.try_as(tests.u('ed'), $$insert into public.issue_dependencies (blocker_id, blocked_id, created_by) values (1, 2, auth.uid())$$),
  '42501', '선후행 표에 직접 쓰지 못함');

-- ── 리비전 검토 ──
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '전투 시스템', '본문 HP 100')$$));
select tests.put('rev1', (select head_rev_id::text from public.documents where id = tests.id('doc')::bigint));
select is(tests.try_as(tests.u('vw'), format($$select public.request_revision_review('{"revision_id": %s, "reviewer_ids": ["%s"]}')$$,
  tests.id('rev1'), tests.u('dev'))), 'PT403', '뷰어는 검토 요청 불가');
select is(tests.try_as(tests.u('ed'), format($$select public.request_revision_review('{"revision_id": %s, "reviewer_ids": []}')$$,
  tests.id('rev1'))), 'PT422', '검토자 없이 요청 불가');
select is(tests.val_as(tests.u('ed'), format($$select public.request_revision_review('{"revision_id": %s, "reviewer_ids": ["%s", "%s"], "note": "구현 가능 여부", "due_date": "2026-12-20"}')::text$$,
  tests.id('rev1'), tests.u('dev'), tests.u('vw'))), '2', '검토자 두 명에게 요청');
select is(tests.val_as(tests.u('ed'), format($$select public.request_revision_review('{"revision_id": %s, "reviewer_ids": ["%s"], "note": "구현 가능 여부", "due_date": "2026-12-20"}')::text$$,
  tests.id('rev1'), tests.u('dev'))), '0', '같은 요청 반복은 바뀐 것 없음');
select is((select discipline from public.revision_reviews where revision_id = tests.id('rev1')::bigint and reviewer_id = tests.u('dev')), 'dev',
  '검토자 직군이 기록됨');
select ok((select data->'audience' @> to_jsonb(tests.u('dev')) from public.change_log where action = 'review_request' order by id desc limit 1),
  '검토자에게 알림');
select is(tests.val_as(tests.u('dev'), $$select count(*)::text from public.get_notifications_v2(null, 50) n where n->>'kind' = 'assign' and n->>'action' = 'review_request'$$),
  '1', '검토 요청은 담당 지정 종류의 알림');
select is(tests.val_as(tests.u('dev'), $$select count(*)::text from jsonb_array_elements(public.get_my_work()) x where x->>'kind' = 'review'$$),
  '1', '내 할 일에 검토 요청');
select is(tests.val_as(tests.u('dev'), $$select (x->>'due') from jsonb_array_elements(public.get_my_work()) x where x->>'kind' = 'review'$$),
  '2026-12-20', '검토 마감이 내 할 일 마감');

select tests.put('rv_dev', (select id::text from public.revision_reviews where revision_id = tests.id('rev1')::bigint and reviewer_id = tests.u('dev')));
select tests.put('rv_vw', (select id::text from public.revision_reviews where revision_id = tests.id('rev1')::bigint and reviewer_id = tests.u('vw')));
select is(tests.try_as(tests.u('ed'), format($$select public.decide_revision_review(%s, 'approved', null)$$, tests.id('rv_dev'))), 'PT403',
  '검토자가 아니면 결정 불가');
select is(tests.try_as(tests.u('dev'), format($$select public.decide_revision_review(%s, 'changes_requested', '  ')$$, tests.id('rv_dev'))), 'PT422',
  '수정 요청에는 의견 필요');
select is(tests.try_as(tests.u('dev'), format($$select public.decide_revision_review(%s, 'changes_requested', '쿨다운 정의 필요')$$, tests.id('rv_dev'))), 'ok',
  '수정 요청 기록');
select is((select state || ':' || decision_note from public.revision_reviews where id = tests.id('rv_dev')::bigint), 'changes_requested:쿨다운 정의 필요',
  '상태·의견 저장');
select ok((select data->'audience' @> to_jsonb(tests.u('ed')) from public.change_log where action = 'review_decide' order by id desc limit 1),
  '요청자에게 결정 알림');
select is(tests.try_as(tests.u('vw'), format($$select public.decide_revision_review(%s, 'approved', '')$$, tests.id('rv_vw'))), 'ok',
  '뷰어 검토자도 승인 가능');
select is(tests.val_as(tests.u('dev'), $$select count(*)::text from jsonb_array_elements(public.get_my_work()) x where x->>'kind' = 'review'$$),
  '0', '결정한 검토는 내 할 일에서 빠짐');
select is(tests.val_as(tests.u('vw'), format($$select string_agg(state, ',' order by reviewer_name) from public.v_revision_reviews where revision_id = %s$$, tests.id('rev1'))),
  'changes_requested,approved', '뷰에서 상태 확인');
-- 다시 요청하면 대기로
select is(tests.val_as(tests.u('ed'), format($$select public.request_revision_review('{"revision_id": %s, "reviewer_ids": ["%s"]}')::text$$,
  tests.id('rev1'), tests.u('dev'))), '1', '수정 후 재요청');
select is((select state from public.revision_reviews where id = tests.id('rv_dev')::bigint), 'pending', '재요청하면 대기');
select is(tests.try_as(tests.u('vw'), format($$select public.cancel_revision_review(%s)$$, tests.id('rv_dev'))), 'PT403',
  '관계없는 뷰어는 취소 불가');
select is(tests.try_as(tests.u('ed'), format($$select public.cancel_revision_review(%s)$$, tests.id('rv_dev'))), 'ok', '요청자는 취소');
-- 확정된 리비전은 요청·결정 불가
select is(tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 1, null)->>'version_no'$$, tests.id('doc'))), '1', '확정');
select is(tests.try_as(tests.u('ed'), format($$select public.request_revision_review('{"revision_id": %s, "reviewer_ids": ["%s"]}')$$,
  tests.id('rev1'), tests.u('dev'))), 'PT422', '확정된 리비전은 검토 요청 불가');

-- ── 내 할 일: 담당 기획서·이슈 ──
select tests.val_as(tests.u('ed'), format($$select public.update_document_meta_v2('{"id": %s, "assignee_id": "%s", "due_date": "2026-12-01"}')$$,
  tests.id('doc'), tests.u('dev')));
select is(tests.val_as(tests.u('dev'), $$select count(*)::text from jsonb_array_elements(public.get_my_work()) x where x->>'kind' = 'doc'$$),
  '1', '담당 기획서');

-- ── 기획서 → 이슈 ──
select tests.put('b1', tests.val_as(tests.u('ed'), $$select public.create_build('40.0.1', '전달 빌드')$$));
select is(tests.try_as(tests.u('vw'), format($$select public.create_issues_from_revision('{"revision_id": %s, "issues": [{"title": "x"}]}')$$,
  tests.id('rev1'))), 'PT403', '뷰어는 확정본에서 이슈 일괄 생성 불가');
select tests.val_as(tests.u('ed'), format($$select public.save_document(%s, 1, '전투 시스템', '본문 HP 120', null)$$, tests.id('doc')));
select tests.put('rev2', (select head_rev_id::text from public.documents where id = tests.id('doc')::bigint));
select is(tests.try_as(tests.u('ed'), format($$select public.create_issues_from_revision('{"revision_id": %s, "issues": [{"title": "x"}]}')$$,
  tests.id('rev2'))), 'PT422', '초안에서는 이슈 일괄 생성 불가');
select is(tests.try_as(tests.u('ed'), format($$select public.create_issues_from_revision('{"revision_id": %s, "build_id": %s, "issues": [{"title": "개발 구현", "discipline": "dev"}, {"title": ""}]}')$$,
  tests.id('rev1'), tests.id('b1'))), 'PT422', '하나라도 잘못되면 실패');
select is((select count(*)::text from public.issues where title = '개발 구현'), '0', '실패하면 아무것도 만들지 않음(한 트랜잭션)');
select tests.put('made', tests.val_as(tests.u('ed'), format($$select public.create_issues_from_revision('{"revision_id": %s, "build_id": %s, "issues": [{"title": "개발 구현", "discipline": "dev", "assignee_id": "%s", "description": "기준 DOC-%s@v1"}, {"title": "아트 발주", "discipline": "art3d", "type": "request"}]}')::text$$,
  tests.id('rev1'), tests.id('b1'), tests.u('dev'), tests.id('doc'))));
select is(jsonb_array_length(tests.id('made')::jsonb), 2, '직군별 이슈 두 개');
select is((select count(*)::text from public.issue_spec_links where document_id = tests.id('doc')::bigint and revision_id = tests.id('rev1')::bigint),
  '2', '두 이슈 모두 v1에 연결');
select is((select string_agg(coalesce(discipline, '-') || ':' || build_id::text, ',' order by id) from public.issues
  where id in (select (x)::bigint from jsonb_array_elements_text(tests.id('made')::jsonb) x)), 'dev:' || tests.id('b1') || ',art3d:' || tests.id('b1'),
  '직군·빌드 기록');
select is(tests.val_as(tests.u('dev'), $$select count(*)::text from jsonb_array_elements(public.get_my_work()) x where x->>'kind' = 'issue'$$),
  '1', '내 이슈가 내 할 일에');
select tests.put('i_dev', (tests.id('made')::jsonb->>0));
select tests.put('i_art', (tests.id('made')::jsonb->>1));

-- ── 열람 명단 ──
select tests.val_as(tests.u('dev'), format($$select public.ack_document(%s)$$, tests.id('rev1')));
select is(tests.val_as(tests.u('vw'), format($$select count(*)::text from jsonb_array_elements(public.get_ack_roster(null, %s)) x where x->>'acked_at' is not null$$, tests.id('rev1'))),
  '1', '확인한 멤버 한 명');
select ok(tests.val_as(tests.u('vw'), format($$select count(*)::text from jsonb_array_elements(public.get_ack_roster(null, %s)) x where x->>'acked_at' is null$$, tests.id('rev1')))::int >= 2,
  '미확인 멤버도 명단에');
select is(tests.val_as(tests.u('vw'), format($$select public.get_ack_roster(null, %s)::text$$, tests.id('rev2'))), null, '초안은 명단 없음');

-- ── 이슈 첨부 ──
select tests.put('att', gen_random_uuid()::text);
select tests.put('ipath', format('issues/%s/%s.webp', tests.id('i_dev'), tests.id('att')));
select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', 'issues/%s/%s.pdf', '%s', '{"mimetype":"application/pdf","size":10}')$$, tests.id('i_dev'), gen_random_uuid(), tests.u('vw'))), '42501',
  '이슈에는 이미지 경로만 업로드');
select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', 'issues/999999/%s.png', '%s', '{"mimetype":"image/png","size":10}')$$, gen_random_uuid(), tests.u('vw'))), '42501',
  '없는 이슈 아래 업로드 불가');
select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', '%s', '%s', '{"mimetype":"image/webp","size":2048}')$$, tests.id('ipath'), tests.u('vw'))), 'ok',
  '뷰어도 이슈 스크린샷 업로드');
select is(tests.try_as(tests.u('ed'), format($$select public.register_issue_attachment(%s, '%s', 'shot.png')$$, tests.id('i_dev'), tests.id('ipath'))), 'PT403',
  '남이 올린 파일은 등록 불가');
select is(tests.try_as(tests.u('vw'), format($$select public.register_issue_attachment(%s, '%s', 'shot.png')$$, tests.id('i_art'), tests.id('ipath'))), 'PT422',
  '다른 이슈 경로로 등록 불가');
select is(tests.val_as(tests.u('vw'), format($$select public.register_issue_attachment(%s, '%s', '버그 화면.png')::text$$, tests.id('i_dev'), tests.id('ipath'))), tests.id('att'),
  '본인 파일 등록');
select is((select coalesce(document_id::text, '-') || ':' || issue_id || ':' || mime || ':' || size_bytes from public.attachments where id = tests.id('att')::uuid),
  '-:' || tests.id('i_dev') || ':image/webp:2048', '이슈 첨부 행');
select is(tests.try(format($$insert into public.attachments (id, storage_path, original_name, mime, size_bytes, created_by) values (gen_random_uuid(), 'x/y', 'n', 'image/png', 1, '%s')$$, tests.u('ed'))),
  '23514', '기획서·이슈 중 하나는 있어야 함');
-- 참조 판정: 설명이나 댓글에 att: 참조가 없으면 7일 뒤 고아
update public.attachments set created_at = now() - interval '8 days' where id = tests.id('att')::uuid;
select ok((select not app.attachment_in_use(a) from public.attachments a where a.id = tests.id('att')::uuid), '참조 없으면 사용 안 함');
select tests.val_as(tests.u('vw'), format($$select public.add_comment('issue', %s, '재현 화면 ![s](att:%s)', 'comment', null, null)$$, tests.id('i_dev'), tests.id('att')));
select ok((select app.attachment_in_use(a) from public.attachments a where a.id = tests.id('att')::uuid), '댓글이 참조하면 사용 중');
select is(tests.try_as(tests.u('ed'), $$select public.get_orphans_admin()$$), 'PT403', '관리자가 아니면 고아 목록 불가');
select tests.put('adm', tests.create_user('adm_v4', 'admin')::text);
select ok(tests.val_as(tests.u('adm'), format($$select (not (public.get_orphans_admin()->'candidates' @> '[{"id": "%s"}]'))::text$$, tests.id('att')))::boolean,
  '참조된 이슈 첨부는 고아 후보가 아님');
select is(tests.val_as(tests.u('vw'), format($$select count(*)::text from public.attachments where issue_id = %s$$, tests.id('i_dev'))), '1', '멤버가 읽을 수 있음');

-- ── search_v2 ──
select tests.val_as(tests.u('ed'), $$select public.create_document(null, 'art3d', '몬스터 전투 AI', '전투 패턴')$$);
select is(tests.val_as(tests.u('ed'), $$select title from public.search_v2('전투 시스템', '{}') limit 1$$), '전투 시스템', '제목이 같은 결과가 먼저');
select is(tests.val_as(tests.u('ed'), $$select kind from public.search_v2('쿨다운', '{"kinds": ["comment"]}') limit 1$$), null, '결정 의견은 댓글이 아님');
select is(tests.val_as(tests.u('ed'), $$select kind || ':' || path from public.search_v2('재현 화면', '{}') limit 1$$), 'comment:/issues/' || tests.id('i_dev'),
  '댓글 검색과 이동 경로');
select is(tests.val_as(tests.u('ed'), $$select kind from public.search_v2('버그 화면', '{"kinds": ["attachment"]}') limit 1$$), 'attachment', '첨부 파일명 검색');
select is(tests.val_as(tests.u('ed'), $$select count(*)::text from public.search_v2('전투', '{"discipline": "art3d", "kinds": ["document"]}')$$), '1', '직군 필터');
select is(tests.val_as(tests.u('ed'), format($$select count(*)::text from public.search_v2('구현', '{"build_id": %s, "kinds": ["issue"]}')$$, tests.id('b1'))), '1', '빌드 필터');
select is(tests.val_as(tests.u('ed'), $$select count(*)::text from public.search_v2('   ', '{}')$$), '0', '빈 검색어는 결과 없음');
select is(tests.try_as(null, $$select * from public.search_v2('전투', '{}')$$), '42501', 'anon 검색 불가');

-- ── 이슈 선후행 ──
select tests.put('i3', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title": "통합 테스트", "build_id": %s}')::text$$, tests.id('b1'))));
select is(tests.try_as(tests.u('vw'), format($$select public.add_issue_dependency(%s, %s)$$, tests.id('i_art'), tests.id('i3'))), 'PT403',
  '관계없는 뷰어는 선후행 불가');
select is(tests.try_as(tests.u('ed'), format($$select public.add_issue_dependency(%s, %s)$$, tests.id('i_art'), tests.id('i_dev'))), 'ok', '아트 → 개발');
select is(tests.try_as(tests.u('ed'), format($$select public.add_issue_dependency(%s, %s)$$, tests.id('i_dev'), tests.id('i3'))), 'ok', '개발 → 통합');
select is(tests.try_as(tests.u('ed'), format($$select public.add_issue_dependency(%s, %s)$$, tests.id('i3'), tests.id('i_art'))), 'PT422', '순환 거부');
select is(tests.try_as(tests.u('ed'), format($$select public.add_issue_dependency(%s, %s)$$, tests.id('i3'), tests.id('i3'))), 'PT422', '자기 자신 거부');
select is(tests.val_as(tests.u('vw'), format($$select open_blocker_count::text from public.v_issues where id = %s$$, tests.id('i_dev'))), '1', '막힌 이슈 표시');
select is(tests.val_as(tests.u('vw'), format($$select (x->>'open_blocker_count') from public.list_issues('{"build_id": %s}', null, 50) x where (x->>'id')::bigint = %s$$,
  tests.id('b1'), tests.id('i3'))), '1', '보드 목록에도 막힘 수');
select tests.val_as(tests.u('ed'), format($$select public.move_issue(%s, 1, 'done', null, null)$$, tests.id('i_art')));
select is(tests.val_as(tests.u('vw'), format($$select open_blocker_count::text from public.v_issues where id = %s$$, tests.id('i_dev'))), '0', '선행 완료면 막힘 해제');
select is(tests.try_as(tests.u('dev'), format($$select public.remove_issue_dependency(%s, %s)$$, tests.id('i_art'), tests.id('i_dev'))), 'ok',
  '뒤 이슈 담당자는 관계 해제 가능');
select is((select count(*)::text from public.issue_dependencies), '1', '남은 관계 하나');

-- ── 캘린더: 직군·빌드 키 추가 ──
select tests.val_as(tests.u('ed'), format($$select public.update_issue(%s, (select version from public.issues where id = %s), '{"due_date": "2026-12-10"}', null)$$, tests.id('i3'), tests.id('i3')));
select is(tests.val_as(tests.u('ed'), $$select (x->>'build_id') || ':' || (x->>'blocked') from jsonb_array_elements(public.get_calendar('2026-12-01', '2026-12-31')) x where x->>'kind' = 'issue_due'$$),
  tests.id('b1') || ':true', '캘린더 이슈에 빌드·막힘 정보');
select is(tests.val_as(tests.u('ed'), $$select x->>'discipline' from jsonb_array_elements(public.get_calendar('2026-12-01', '2026-12-31')) x where x->>'kind' = 'doc_due'$$),
  'dev', '캘린더 기획서 마감에 직군');

select * from finish();
