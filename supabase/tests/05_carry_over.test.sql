-- 빌드 이관과 이력 보존 (DESIGN 6.3)
select plan(19);

select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('ed', tests.create_user('editor', 'editor')::text);

select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '조사 결과 기록', 'v1')$$));
select tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 1, '배포')$$, tests.id('doc')));
select tests.put('v1', (select latest_published_rev_id::text from public.documents where id = tests.id('doc')::bigint));

select tests.put('b1', tests.val_as(tests.u('ed'), $$select public.create_build('910.0.1')$$));
select tests.put('b2', tests.val_as(tests.u('ed'), $$select public.create_build('910.0.2')$$));
select tests.put('b3', tests.val_as(tests.u('ed'), $$select public.create_build('910.0.3')$$));
select tests.val_as(tests.u('ed'), format($$select public.set_build_status(%s, 'active')$$, tests.id('b1')));
select tests.put('cat', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '조사')$$, tests.id('b1'))));
select tests.put('i1', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, %s, '조사 결과 기록', 'dev', 'feature', '1단계', %s)$$, tests.id('b1'), tests.id('cat'), tests.id('doc'))));
select tests.put('i2', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, %s, '장비 사용', 'art3d', 'resource', '', null)$$, tests.id('b1'), tests.id('cat'))));
select tests.put('i3', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '완료 항목', 'dev', 'feature', '', %s)$$, tests.id('b1'), tests.id('doc'))));
select tests.val_as(tests.u('ed'), format($$select public.update_item(%s, '완료 항목', 'dev', 'feature', '', 'done', null)$$, tests.id('i3')));

-- 잘못된 요청
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, null, null, false, '사유')$$, tests.id('b1'))), 'PT422',
  '대상 빌드 없이 이관 불가 (미배정으로 빼기는 별도 기능)');
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, null, false, '사유')$$, tests.id('b1'), tests.id('b1'))), 'PT422',
  '같은 빌드로 이관 불가');
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, null, false, '')$$, tests.id('b1'), tests.id('b2'))), 'PT422',
  '이관은 사유 필수');
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, array[%s, %s], false, '사유')$$,
  tests.id('b1'), tests.id('b2'), tests.id('i1'), tests.id('i3'))), 'PT422',
  '완료 항목이 섞이면 전체 거부');
select is((select status from public.build_items where id = tests.id('i1')::bigint), 'todo', '거부되면 아무것도 바뀌지 않음 (롤백)');

-- 이관: 원본은 남고 새 항목이 생긴다
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, null, false, '일정 부족')$$, tests.id('b1'), tests.id('b2'))), 'ok',
  '미완료 항목 전체 이관');
select is((select status from public.build_items where id = tests.id('i1')::bigint), 'carried_over', '원본 항목은 원래 빌드에 carried_over로 남음');
select tests.put('n1', (select id::text from public.build_items where carried_from_item_id = tests.id('i1')::bigint));
select results_eq(
  format($$select build_id, title, scope_note, document_id, pinned_revision_id, status from public.build_items where id = %s$$, tests.id('n1')),
  format($$values (%s::bigint, '조사 결과 기록'::text, '1단계'::text, %s::bigint, %s::bigint, 'todo'::text)$$, tests.id('b2'), tests.id('doc'), tests.id('v1')),
  '새 항목은 제목·범위·문서·고정 버전을 그대로 복사'
);
select is((select c.name from public.build_items i join public.categories c on c.id = i.category_id where i.id = tests.id('n1')::bigint), '조사',
  '대상 빌드에 같은 이름 카테고리 자동 생성');
select is((select carried_to_item_id::text from public.v_build_items where id = tests.id('i1')::bigint), tests.id('n1'),
  '원본에서 이관 대상 항목을 조회할 수 있음');
select is((select status from public.build_items where id = tests.id('i3')::bigint), 'done', '완료 항목은 이관하지 않음');
select is((select count(*)::int from public.change_log where action = 'carry_over' and build_id in (tests.id('b1')::bigint, tests.id('b2')::bigint)), 2,
  '원본·대상 빌드 양쪽에 이관 이력');

-- 중복 이관 불가, 이관된 항목은 수정 불가
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, array[%s], false, '또')$$, tests.id('b1'), tests.id('b3'), tests.id('i1'))), 'PT422',
  '이미 이관된 항목은 다시 이관 불가');
select is(tests.try(format($$insert into public.build_items (build_id, title, created_by, carried_from_item_id) values (%s, 'x', '%s', %s)$$,
  tests.id('b3'), tests.u('ed'), tests.id('i1'))), '23505', 'carried_from_item_id UNIQUE (DB 제약)');
select is(tests.try_as(tests.u('ed'), format($$select public.update_item(%s, '바꿈', 'dev', 'feature', '', 'todo', null)$$, tests.id('i1'))), 'PT422',
  '이관된 원본 항목은 수정 불가');

-- 연쇄 이관과 최신 버전 갱신 옵션
select tests.val_as(tests.u('ed'), format($$select public.save_document(%s, 1, '조사 결과 기록', 'v2', null)$$, tests.id('doc')));
select tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 2, 'v2 배포')$$, tests.id('doc')));
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, array[%s], true, '다음 빌드로')$$, tests.id('b2'), tests.id('b3'), tests.id('n1'))), 'ok',
  '연쇄 이관 (최신 확정본으로 갱신 옵션)');
select is((select r.version_no from public.build_items i join public.doc_revisions r on r.id = i.pinned_revision_id
           where i.carried_from_item_id = tests.id('n1')::bigint), 2, '갱신 옵션이면 새 항목은 v2 고정');
select is((select r.version_no from public.build_items i join public.doc_revisions r on r.id = i.pinned_revision_id
           where i.id = tests.id('n1')::bigint), 1, '중간 빌드의 원본 항목은 v1 그대로');

-- 진행 중 빌드로의 역이관
select tests.val_as(tests.u('ed'), format($$select public.update_item(%s, '장비 사용', 'art3d', 'resource', '', 'todo', null)$$,
  (select id from public.build_items where carried_from_item_id = tests.id('i2')::bigint)));
select is(tests.try_as(tests.u('ed'), format($$select public.carry_over_items(%s, %s, null, false, '완료 빌드로')$$, tests.id('b2'), tests.id('b1'))), 'ok',
  '진행 중 빌드로의 역이관은 가능 (b1이 아직 active)');

select * from finish();
