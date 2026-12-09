-- DESIGN-v2 8장: 캔버스 훅(validate_content, attachment_refs, extract_search_text, check_publish), 편집 임대 RPC, search 확장 (레인 B)
select no_plan();

select tests.put('admin', tests.create_user('adm_c', 'admin')::text);
select tests.put('ed1', tests.create_user('ed1_c', 'editor')::text);
select tests.put('ed2', tests.create_user('ed2_c', 'editor')::text);
select tests.put('vw', tests.create_user('vw_c', 'viewer')::text);
select tests.put('ai', tests.create_user('ai_c', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed1'))));
-- v0.5.0: 이 파일은 능력이 없는 AI의 거부를 검사한다(능력 부여 동작은 5x_cli 테스트).
delete from public.ai_grants where ai_user = tests.u('ai') and capability <> 'doc.write';

-- features.canvas 꺼진 상태에서 캔버스 생성 거부
select is(tests.try_as(tests.u('admin'), $$select public.update_app_meta_v2('{"features":{"canvas":false}}'::jsonb)$$), 'ok', '테스트 트랜잭션에서 관리자 features.canvas 비활성화');
select is(
  tests.try_as(tests.u('ed1'), $$select public.create_document_v2('{"kind":"canvas","discipline":"dev","title":"캔버스","content":"{\"pt_schema\":1,\"type\":\"excalidraw\",\"version\":2,\"elements\":[],\"appState\":{},\"pt_files\":{}}"}'::jsonb)$$),
  'PT422', 'features.canvas=false일 때 캔버스 생성 거부'
);

-- 관리자가 features.canvas 활성화
select is(tests.try_as(tests.u('admin'), $$select public.update_app_meta_v2('{"features":{"canvas":true}}'::jsonb)$$), 'ok', '관리자 features.canvas 활성화');

-- 유효한 캔버스 생성
select tests.put('c1', (tests.val_as(tests.u('ed1'), $$
  select public.create_document_v2(jsonb_build_object(
    'kind', 'canvas',
    'discipline', 'dev',
    'title', '메인 로비 와이어프레임',
    'content', '{"pt_schema":1,"type":"excalidraw","version":2,"elements":[{"id":"t1","type":"text","text":"전투 시작 버튼 att:11111111-1111-1111-1111-111111111111"}],"appState":{"viewBackgroundColor":"#ffffff"},"pt_files":{}}'
  ))->>'id'
$$)));
select ok(tests.id('c1')::bigint > 0, '캔버스 문서 생성 성공 (텍스트 내 att: 오탐 없음)');

-- search_text 추출 및 search() 검색 확인
select is((select search_text from public.doc_revisions where document_id = tests.id('c1')::bigint and rev_no = 1), '전투 시작 버튼 att:11111111-1111-1111-1111-111111111111', '캔버스 텍스트 요소만 search_text에 추출');
select ok(exists(select 1 from public.search('전투 시작') where kind = 'document' and id = tests.id('c1')::bigint), 'search()가 캔버스 텍스트 검색');

-- validate_content 거부 케이스: embeddable, isDeleted, data URL
select is(tests.try_as(tests.u('ed1'), $$
  select public.create_document_v2('{"kind":"canvas","discipline":"dev","title":"금지요소","content":"{\"pt_schema\":1,\"type\":\"excalidraw\",\"version\":2,\"elements\":[{\"id\":\"e1\",\"type\":\"embeddable\"}],\"appState\":{},\"pt_files\":{}}"}'::jsonb)
$$), 'PT422', 'embeddable 요소 거부');
select is(tests.try_as(tests.u('ed1'), $$
  select public.create_document_v2('{"kind":"canvas","discipline":"dev","title":"삭제요소","content":"{\"pt_schema\":1,\"type\":\"excalidraw\",\"version\":2,\"elements\":[{\"id\":\"e1\",\"type\":\"rectangle\",\"isDeleted\":true}],\"appState\":{},\"pt_files\":{}}"}'::jsonb)
$$), 'PT422', 'isDeleted 요소 거부');
select is(tests.try_as(tests.u('ed1'), $$
  select public.create_document_v2('{"kind":"canvas","discipline":"dev","title":"데이터URL","content":"{\"pt_schema\":1,\"type\":\"excalidraw\",\"version\":2,\"elements\":[],\"appState\":{},\"pt_files\":{\"f1\":\"data:image/png;base64,AAAA\"}}"}'::jsonb)
$$), 'PT422', 'data URL 거부');

-- AI는 캔버스 생성·임대 모두 거부
select is(tests.try_as(tests.u('ai'), $$
  select public.create_document_v2('{"kind":"canvas","discipline":"dev","title":"AI캔버스","reason":"테스트","content":"{\"pt_schema\":1,\"type\":\"excalidraw\",\"version\":2,\"elements\":[],\"appState\":{},\"pt_files\":{}}"}'::jsonb)
$$), 'PT403', 'AI 캔버스 생성 거부');
select is(tests.try_as(tests.u('ai'), format($$select public.acquire_edit_lease(%s, 'ai')$$, tests.id('c1'))), 'PT403', 'AI 편집 임대 거부');

-- 편집 임대 획득, 충돌, 갱신, 저장, 인수, 해제
select tests.put('tok1', tests.val_as(tests.u('ed1'), format($$select public.acquire_edit_lease(%s, 'win1')->>'token'$$, tests.id('c1'))));
select ok(tests.id('tok1') is not null, 'ed1 편집 임대 획득');
select is(tests.val_as(tests.u('ed1'), format($$select public.acquire_edit_lease(%s, 'win2')->>'acquired'$$, tests.id('c1'))), 'false', '같은 사람의 두 번째 창도 임대 차단');
select is(tests.val_as(tests.u('ed2'), format($$select public.acquire_edit_lease(%s, 'win3')->>'acquired'$$, tests.id('c1'))), 'false', '다른 편집자 임대 차단');
select is(tests.val_as(tests.u('ed1'), format($$select public.renew_edit_lease(%s, '%s'::uuid)->>'status'$$, tests.id('c1'), tests.id('tok1'))), 'ok', '유효 토큰 갱신 성공');

-- 임대 토큰 없이 save_document_v2 저장 거부 (PT409 lease_lost)
select is(tests.try_as(tests.u('ed1'), format($$
  select public.save_document_v2(jsonb_build_object('id', %s, 'base_rev_no', 1, 'title', '메인 로비', 'content', '{"pt_schema":1,"type":"excalidraw","version":2,"elements":[],"appState":{},"pt_files":{}}'))
$$, tests.id('c1'))), 'PT409', '임대 토큰 없는 캔버스 저장 PT409 거부');

-- 구버전 save_document v1은 PT426
select is(tests.try_as(tests.u('ed1'), format($$
  select public.save_document(%s, 1, '메인 로비', '{"pt_schema":1,"type":"excalidraw","version":2,"elements":[],"appState":{},"pt_files":{}}', 'v1')
$$, tests.id('c1'))), 'PT426', '구버전 save_document 캔버스 저장 PT426');

-- 유효한 임대 토큰으로 저장 성공
select is(tests.try_as(tests.u('ed1'), format($$
  select public.save_document_v2(jsonb_build_object('id', %s, 'base_rev_no', 1, 'title', '메인 로비 v2', 'lease_token', '%s', 'content', '{"pt_schema":1,"type":"excalidraw","version":2,"elements":[{"id":"r1","type":"rectangle"}],"appState":{},"pt_files":{}}'))
$$, tests.id('c1'), tests.id('tok1'))), 'ok', '유효 임대 토큰으로 캔버스 저장 성공');

-- 만료됐지만 아무도 인수하지 않았으면 같은 토큰으로 저장 시 자동 연장
update public.edit_leases set expires_at = now() - interval '1 minute' where document_id = tests.id('c1')::bigint;
select is(tests.try_as(tests.u('ed1'), format($$
  select public.save_document_v2(jsonb_build_object('id', %s, 'base_rev_no', 2, 'title', '메인 로비 v3', 'lease_token', '%s', 'content', '{"pt_schema":1,"type":"excalidraw","version":2,"elements":[{"id":"r2","type":"ellipse"}],"appState":{},"pt_files":{}}'))
$$, tests.id('c1'), tests.id('tok1'))), 'ok', '만료 후 미인수 상태에서 같은 토큰 자동 연장 저장');

-- ed2가 강제 인수 → 세대 +1, ed1 토큰 무효화, lease_take_over 이력 기록
select is(tests.try_as(tests.u('vw'), format($$select public.take_over_edit_lease(%s, '사유')$$, tests.id('c1'))), 'PT403', '뷰어 임대 인수 거부');
select tests.put('tok2', tests.val_as(tests.u('ed2'), format($$select public.take_over_edit_lease(%s, '긴급 수정', 'ed2-pc')->>'token'$$, tests.id('c1'))));
select is(tests.val_as(tests.u('ed1'), format($$select public.renew_edit_lease(%s, '%s'::uuid)->>'status'$$, tests.id('c1'), tests.id('tok1'))), 'lost', '인수 후 이전 토큰 lost 반환');
select ok(exists(select 1 from public.change_log where entity_type = 'lease' and action = 'lease_take_over' and document_id = tests.id('c1')::bigint), 'lease_take_over 이력 기록');
select is(tests.try_as(tests.u('ed2'), format($$select public.release_edit_lease(%s, '%s'::uuid)$$, tests.id('c1'), tests.id('tok2'))), 'ok', '임대 해제 성공');

-- v_edit_leases 보안: authenticated가 edit_leases.token을 직접 읽을 수 없음
select ok(not has_column_privilege('authenticated', 'public.edit_leases', 'token', 'select'), 'edit_leases.token은 authenticated 읽기 금지');

-- check_publish 훅: 확정본에 버전 없는 캔버스 참조(DOC-n) 차단, DOC-n@v1 허용
select tests.try_as(tests.u('ed1'), format($$select public.publish_document(%s, 3, '캔버스 v1 확정')$$, tests.id('c1')));
select tests.put('md_bad', tests.val_as(tests.u('ed1'), format($$select public.create_document(null, 'dev', '미고정 참조 문서', '참고: DOC-%s 입니다')$$, tests.id('c1'))));
select is(tests.try_as(tests.u('ed1'), format($$select public.publish_document(%s, 1, '확정 시도')$$, tests.id('md_bad'))), 'PT422', '버전 없는 캔버스 참조 확정 거부(PT422)');
select tests.try_as(tests.u('ed1'), format($$select public.save_document(%s, 1, '고정 참조 문서', '참고: DOC-%s@v1 입니다', '고정')$$, tests.id('md_bad'), tests.id('c1')));
select is(tests.try_as(tests.u('ed1'), format($$select public.publish_document(%s, 2, '확정')$$, tests.id('md_bad'))), 'ok', '버전 고정 캔버스 참조(DOC-n@v1) 확정 허용');

select * from finish();
