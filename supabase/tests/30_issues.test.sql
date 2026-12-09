-- DESIGN-v2 7장: 이슈 CRUD, 상태 전이표, 권한 매트릭스, 정렬 키, 기획서 연결, 댓글·알림 audience (레인 B)
select no_plan();

select tests.put('admin', tests.create_user('adm_b', 'admin')::text);
select tests.put('ed', tests.create_user('ed_b', 'editor')::text);
select tests.put('vw1', tests.create_user('vw1_b', 'viewer')::text);
select tests.put('vw2', tests.create_user('vw2_b', 'viewer')::text);
select tests.put('ai', tests.create_user('ai_b', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
-- v0.5.0: 이 파일은 능력이 없는 AI의 거부를 검사한다(능력 부여 동작은 5x_cli 테스트).
delete from public.ai_grants where ai_user = tests.u('ai') and capability <> 'doc.write';
select tests.put('dis', tests.create_user('dis_b', 'viewer', 'disabled')::text);

select tests.put('b1', tests.val_as(tests.u('ed'), $$select public.create_build('10.0.1', '스프린트 1')$$));
select tests.put('b2', tests.val_as(tests.u('ed'), $$select public.create_build('10.0.2', '스프린트 2')$$));
select tests.put('doc1', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '전투 기획서', '본문')$$));
select tests.put('item1', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '전투 구현', 'dev', 'feature', '', %s)$$, tests.id('b1'), tests.id('doc1'))));

-- AI는 이슈 쓰기 전면 거부
select is(tests.try_as(tests.u('ai'), $$select public.create_issue('{"title":"AI 이슈"}'::jsonb)$$), 'PT403', 'AI 이슈 생성 거부');

-- 뷰어: 백로그 생성 허용, 빌드 직접 생성(항목 없이) 거부, 항목 아래 생성 허용
select tests.put('i_back', tests.val_as(tests.u('vw1'), $$select public.create_issue('{"title":"백로그 버그","type":"bug","priority":"p1","labels":[" UI ","ui","Bug"]}'::jsonb)$$));
select ok(tests.id('i_back')::bigint > 0, '뷰어 백로그 이슈 생성');
select is((select labels from public.issues where id = tests.id('i_back')::bigint), array['bug','ui'], '라벨 정규화(공백·소문자·중복 제거)');
select is(tests.try_as(tests.u('vw1'), format($$select public.create_issue('{"title":"빌드 직접","build_id":%s}'::jsonb)$$, tests.id('b1'))), 'PT403', '뷰어 빌드 직접 생성 거부');
select tests.put('i_item', tests.val_as(tests.u('vw1'), format($$select public.create_issue('{"title":"항목 하위","build_id":%s,"item_id":%s}'::jsonb)$$, tests.id('b1'), tests.id('item1'))));
select ok(tests.id('i_item')::bigint > 0, '뷰어 항목 하위 이슈 생성');

-- 비활성·AI 담당자 거부
select is(tests.try_as(tests.u('ed'), format($$select public.create_issue('{"title":"AI배정","assignee_id":"%s"}'::jsonb)$$, tests.u('ai'))), 'PT422', 'AI 담당자 거부');
select is(tests.try_as(tests.u('ed'), format($$select public.create_issue('{"title":"비활성배정","assignee_id":"%s"}'::jsonb)$$, tests.u('dis'))), 'PT422', '비활성 담당자 거부');

-- 백로그에 item_id 연결 거부
select is(tests.try_as(tests.u('ed'), format($$select public.create_issue('{"title":"백로그항목","item_id":%s,"build_id":null}'::jsonb)$$, tests.id('item1'))), 'ok', 'item_id만 주면 해당 빌드로 자동 설정');
select is(tests.try_as(tests.u('ed'), format($$select public.set_issue_build(%s, 1, null, %s, '테스트')$$, tests.id('i_item'), tests.id('item1'))), 'PT422', '백로그에 item_id 조합 거부');

-- 뷰어 필드 편집·자기 배정·허용 키 검사
select is(tests.try_as(tests.u('vw2'), format($$select public.update_issue(%s, 1, '{"title":"남이 수정"}'::jsonb)$$, tests.id('i_back'))), 'PT403', '관계없는 뷰어 제목 수정 거부');
select is(tests.try_as(tests.u('vw2'), format($$select public.update_issue(%s, 1, '{"assignee_id":"%s"}'::jsonb)$$, tests.id('i_back'), tests.u('vw2'))), 'ok', '미배정 이슈 뷰어 자기 배정 허용');
select is(tests.try_as(tests.u('vw2'), format($$select public.update_issue(%s, 2, '{"title":"담당자 수정","description":"상세 설명"}'::jsonb)$$, tests.id('i_back'))), 'ok', '담당 뷰어 필드 수정 허용');
select is(tests.try_as(tests.u('vw2'), format($$select public.update_issue(%s, 3, '{"discipline":"dev"}'::jsonb)$$, tests.id('i_back'))), 'PT403', '뷰어 비허용 키(discipline) 거부');
select is(tests.try_as(tests.u('vw2'), format($$select public.update_issue(%s, 99, '{"title":"충돌"}'::jsonb)$$, tests.id('i_back'))), 'PT409', 'expected_version 불일치 PT409');

-- 이력 계약: data.audience 포함, description 전문 대신 description_length만 기록
select ok(exists(
  select 1 from public.change_log
  where entity_type = 'issue' and entity_id = tests.id('i_back') and action = 'issue_update'
    and jsonb_typeof(data->'audience') = 'array'
    and (data->'after'->>'description_length')::int > 0
    and not (data->'after' ? 'description')
), '이슈 이력에 audience와 description_length만 기록');

-- 상태 전이표 (7.3) 및 closed_at
select is(tests.try_as(tests.u('vw2'), format($$select public.move_issue(%s, 3, 'review')$$, tests.id('i_back'))), 'PT422', 'todo → review 직접 전이 거부');
select is(tests.try_as(tests.u('vw2'), format($$select public.move_issue(%s, 3, 'in_progress')$$, tests.id('i_back'))), 'ok', 'todo → in_progress 허용');
select is(tests.try_as(tests.u('vw2'), format($$select public.move_issue(%s, 4, 'review')$$, tests.id('i_back'))), 'ok', 'in_progress → review 허용');
select is(tests.try_as(tests.u('vw2'), format($$select public.move_issue(%s, 5, 'done')$$, tests.id('i_back'))), 'ok', 'review → done 허용');
select ok((select closed_at is not null from public.issues where id = tests.id('i_back')::bigint), 'done 전이 시 closed_at 기록');
select is(tests.try_as(tests.u('vw2'), format($$select public.move_issue(%s, 6, 'todo')$$, tests.id('i_back'))), 'PT403', 'done 재오픈은 담당 뷰어라도 보고자 아니면 거부');
select is(tests.try_as(tests.u('vw1'), format($$select public.move_issue(%s, 6, 'todo')$$, tests.id('i_back'))), 'ok', '보고자(vw1)는 done 재오픈 허용');
select ok((select closed_at is null from public.issues where id = tests.id('i_back')::bigint), '재오픈 시 closed_at 초기화');

-- 미배정 이슈를 뷰어가 상태 이동 시 자동 자기 배정
select tests.put('i_un', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"미배정","build_id":%s}'::jsonb)$$, tests.id('b1'))));
select is(tests.try_as(tests.u('vw2'), format($$select public.move_issue(%s, 1, 'in_progress')$$, tests.id('i_un'))), 'ok', '미배정 이슈 뷰어 이동 허용');
select is((select assignee_id from public.issues where id = tests.id('i_un')::bigint), tests.u('vw2'), '미배정 이동 시 자동 자기 배정');

-- 순서 키 중간값 및 1e-6 미만 시 재번호 매기기
select tests.put('s1', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"정렬1","build_id":%s}'::jsonb)$$, tests.id('b2'))));
select tests.put('s2', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"정렬2","build_id":%s}'::jsonb)$$, tests.id('b2'))));
select tests.put('s3', tests.val_as(tests.u('ed'), format($$select public.create_issue('{"title":"정렬3","build_id":%s}'::jsonb)$$, tests.id('b2'))));
-- s1과 s2 사이 간격을 1e-7로 강제 축소 후 s3를 사이에 끼워넣기
update public.issues set sort_key = 1000.0000000 where id = tests.id('s1')::bigint;
update public.issues set sort_key = 1000.0000001 where id = tests.id('s2')::bigint;
select is(tests.try_as(tests.u('ed'), format($$select public.move_issue(%s, 1, 'todo', %s, %s)$$, tests.id('s3'), tests.id('s1'), tests.id('s2'))), 'ok', '간격 1e-6 미만 시 열 재번호 후 중간값 배치');
select ok((select (select sort_key from public.issues where id = tests.id('s1')::bigint) < (select sort_key from public.issues where id = tests.id('s3')::bigint)
  and (select sort_key from public.issues where id = tests.id('s3')::bigint) < (select sort_key from public.issues where id = tests.id('s2')::bigint)), '재번호 후 순서 s1 < s3 < s2 유지');

-- 기획서 연결: 확정본 없는 문서 거부, 확정 후 연결·재고정·해제
select is(tests.try_as(tests.u('ed'), format($$select public.link_issue_spec(%s, 1, %s)$$, tests.id('s1'), tests.id('doc1'))), 'PT422', '확정본 없는 기획서 연결 거부');
select tests.try_as(tests.u('ed'), format($$select public.publish_document(%s, 1, 'v1 확정')$$, tests.id('doc1')));
select is(tests.try_as(tests.u('vw1'), format($$select public.link_issue_spec(%s, 1, %s)$$, tests.id('s1'), tests.id('doc1'))), 'PT403', '뷰어 기획서 연결 거부');
select is(tests.try_as(tests.u('ed'), format($$select public.link_issue_spec(%s, 1, %s)$$, tests.id('s1'), tests.id('doc1'))), 'ok', '확정 기획서 연결 성공');
select tests.try_as(tests.u('ed'), format($$select public.save_document(%s, 1, '전투 기획서', 'v2 본문', '갱신')$$, tests.id('doc1')));
select tests.try_as(tests.u('ed'), format($$select public.publish_document(%s, 2, 'v2 확정')$$, tests.id('doc1')));
select is((select is_outdated from public.v_issue_spec_links where issue_id = tests.id('s1')::bigint and document_id = tests.id('doc1')::bigint), true, '새 확정본 생기면 is_outdated=true');
select is(tests.try_as(tests.u('ed'), format($$select public.repin_issue_spec(%s, 2, %s)$$, tests.id('s1'), tests.id('doc1'))), 'ok', '이슈 기획서 재고정');
select is((select linked_version_no from public.v_issue_spec_links where issue_id = tests.id('s1')::bigint and document_id = tests.id('doc1')::bigint), 2, '재고정 후 v2 반영');
select is(tests.try_as(tests.u('ed'), format($$select public.unlink_issue_spec(%s, 3, %s)$$, tests.id('s1'), tests.id('doc1'))), 'ok', '이슈 기획서 연결 해제');

-- 감시, 이슈 댓글 훅, 통계, 관리자 일괄 담당자 변경
select is(tests.try_as(tests.u('vw1'), format($$select public.watch_issue(%s, true)$$, tests.id('s1'))), 'ok', '이슈 감시 등록');
select is(tests.try_as(tests.u('vw1'), format($$select public.add_comment('issue', %s, '이슈 댓글', 'comment', null, null)$$, tests.id('s1'))), 'ok', '이슈 대상 댓글 허용');
select ok(exists(select 1 from public.change_log where entity_type = 'comment' and action = 'comment'
  and actor_id = tests.u('vw1') and data->'audience' @> jsonb_build_array(tests.u('ed'))
  and not data->'audience' @> jsonb_build_array(tests.u('vw1'))), '이슈 댓글은 작성자를 제외하고 보고자에게 알림을 보낸다');
select ok((tests.val_as(tests.u('ed'), format($$select public.get_issue_stats(%s)->>'total'$$, tests.id('b2'))))::int >= 3, 'get_issue_stats 정상 집계');

-- 담당자 비활성 후 관리자 일괄 교체
select is(tests.try_as(tests.u('admin'), format($$select public.reassign_issues_admin('%s', '%s', '퇴사자 인수인계')$$, tests.u('vw2'), tests.u('vw1'))), 'ok', '관리자 일괄 담당자 교체');
select is((select assignee_id from public.issues where id = tests.id('i_un')::bigint), tests.u('vw1'), '일괄 교체 반영 확인');

-- 뷰어 삭제: 본인 보고 todo만 허용 (reassign_issues_admin으로 version=8)
select is(tests.try_as(tests.u('vw2'), format($$select public.delete_issue(%s, 8, '삭제')$$, tests.id('i_back'))), 'PT403', '보고자 아닌 뷰어 삭제 거부');
select is(tests.try_as(tests.u('vw1'), format($$select public.delete_issue(%s, 8, '중복 제거')$$, tests.id('i_back'))), 'ok', '보고자 뷰어 todo 이슈 삭제 허용');
select is(tests.try_as(tests.u('vw1'), format($$select public.add_comment('issue', %s, '삭제된 이슈 댓글', 'comment', null, null)$$, tests.id('i_back'))), 'PT404', '삭제된 이슈 댓글 거부');

select * from finish();
