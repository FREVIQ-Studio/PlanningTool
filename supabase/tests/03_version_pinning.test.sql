-- 확정 버전 고정 (DESIGN 1.1, 6.1, 10장) — 가장 중요한 규칙
select plan(30);

select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('ed', tests.create_user('editor', 'editor')::text);
select tests.put('ed2', tests.create_user('editor2', 'editor')::text);
select tests.put('vw', tests.create_user('viewer', 'viewer')::text);

-- 기획서 작성 → 저장 → 확정 v1
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '조사 시스템', '# v1 본문')$$));
select is(tests.val_as(tests.u('ed'), format($$select publish_state from public.v_documents where id = %s$$, tests.id('doc'))),
  'draft', '새 기획서는 작성 중(draft)');
select is(tests.try_as(tests.u('ed'), format($$select public.publish_document(%s, 1, repeat('x', 1001))$$, tests.id('doc'))), 'PT422',
  '확정 사유가 너무 길면 거부(v0.3.4부터 사유는 선택)');
select is(tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 1, '첫 배포')->>'version_no'$$, tests.id('doc'))),
  '1', 'v1 확정');
select tests.put('rev_v1', (select latest_published_rev_id::text from public.documents where id = tests.id('doc')::bigint));

-- 빌드·항목에 v1 고정
select tests.put('b2', tests.val_as(tests.u('ed'), $$select public.create_build('901.0.2', '조사', '', null, null)$$));
select tests.put('cat', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '조사')$$, tests.id('b2'))));
select tests.put('item', tests.val_as(tests.u('ed'),
  format($$select public.create_item(%s, %s, '조사 시스템', 'dev', 'feature', '1단계', %s)$$, tests.id('b2'), tests.id('cat'), tests.id('doc'))));
select is((select pinned_revision_id::text from public.build_items where id = tests.id('item')::bigint), tests.id('rev_v1'),
  '항목 생성 시 최신 확정본(v1)이 자동 고정');

-- 원본 수정·v2 확정
select is(tests.val_as(tests.u('ed'), format($$select public.save_document(%s, 1, '조사 시스템 (개정)', '# v2 본문', '개정')->>'rev_no'$$, tests.id('doc'))),
  '2', '저장하면 리비전 2');
select is(tests.val_as(tests.u('ed'), format($$select publish_state from public.v_documents where id = %s$$, tests.id('doc'))),
  'published_with_changes', '확정본 + 작성 중 변경');
select is(tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 2, '개정 배포')->>'version_no'$$, tests.id('doc'))),
  '2', 'v2 확정');

select is((select pinned_revision_id::text from public.build_items where id = tests.id('item')::bigint), tests.id('rev_v1'),
  '원본을 v2로 확정해도 항목은 v1 그대로');
select results_eq(
  format($$select pinned_title, pinned_version_no, latest_version_no, is_outdated from public.v_build_items where id = %s$$, tests.id('item')),
  $$values ('조사 시스템'::text, 1, 2, true)$$,
  '빌드 문맥은 고정 리비전의 제목(v1)을 보여 주고, 최신 확정 v2가 있음을 표시');
select is((select content from public.doc_revisions where id = tests.id('rev_v1')::bigint), '# v1 본문',
  'v1 리비전 본문은 그대로');

-- 불변성 (대시보드 SQL 편집기 상황: postgres 권한)
select is(tests.try(format($$update public.doc_revisions set content = '변조' where id = %s$$, tests.id('rev_v1'))), 'PT422',
  '확정 리비전 본문 수정은 postgres 권한에서도 거부');
select is(tests.try(format($$update public.doc_revisions set publish_note = '변조' where id = %s$$, tests.id('rev_v1'))), 'PT422',
  '확정 정보 수정 거부');
select is(tests.try(format($$delete from public.doc_revisions where id = %s$$, tests.id('rev_v1'))), 'PT422',
  '리비전 삭제 거부');
select isnt(tests.try($$truncate public.doc_revisions cascade$$), 'ok', '리비전 테이블 비우기 거부');

-- 미확정 리비전·다른 문서 리비전 고정 금지
select is(tests.val_as(tests.u('ed'), format($$select public.save_document(%s, 2, '조사 시스템 (개정)', '# v3 초안', null)->>'rev_no'$$, tests.id('doc'))),
  '3', '리비전 3 (미확정)');
select is(tests.try(format($$update public.build_items set pinned_revision_id = (select id from public.doc_revisions where document_id = %s and rev_no = 3) where id = %s$$,
  tests.id('doc'), tests.id('item'))), 'PT422', '미확정 리비전은 고정 불가 (트리거)');
select tests.put('doc_b', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'art3d', '다른 문서', 'x')$$));
select tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 1, '배포')$$, tests.id('doc_b')));
select is(tests.try(format($$update public.build_items set pinned_revision_id = (select latest_published_rev_id from public.documents where id = %s) where id = %s$$,
  tests.id('doc_b'), tests.id('item'))), '23503', '다른 문서의 리비전은 고정 불가 (복합 FK)');
select is(tests.try_as(tests.u('ed'), format($$select public.repin_item(%s, (select latest_published_rev_id from public.documents where id = %s), %s, '잘못')$$,
  tests.id('item'), tests.id('doc_b'), tests.id('rev_v1'))), 'PT422', 'repin도 다른 문서 리비전 거부');

-- 확정은 최신 리비전에만
select is(tests.try_as(tests.u('ed'), format($$select public.publish_document(%s, 2, '옛것')$$, tests.id('doc'))), 'PT409',
  '최신이 아닌 리비전 확정 거부');

-- 낙관적 잠금
select is(tests.try_as(tests.u('ed2'), format($$select public.save_document(%s, 2, '조사 시스템', '늦은 저장', null)$$, tests.id('doc'))), 'PT409',
  '오래된 base_rev_no로 저장하면 PT409');
select is(tests.val_as(tests.u('ed2'), format($$select public.save_document(%s, 3, '조사 시스템 (개정)', '# v3 초안', null)->>'unchanged'$$, tests.id('doc'))),
  'true', '내용이 같으면 새 리비전을 만들지 않음');
select is(tests.val_as(tests.u('ed2'), format($$select public.save_document(%s, 3, '조사 시스템 (개정)', '충돌 후 덮어쓰기', '충돌 후 저장')->>'rev_no'$$, tests.id('doc'))),
  '4', '최신 rev_no를 base로 다시 보내면 저장 (이전 리비전 보존)');
select is((select content from public.doc_revisions where document_id = tests.id('doc')::bigint and rev_no = 3), '# v3 초안',
  '덮어쓴 뒤에도 이전 리비전 내용이 남아 있음');

-- 배정 규칙
select is(tests.try_as(tests.u('ed'), format($$select public.assign_document(%s, %s, null)$$, tests.id('item'), tests.id('doc_b'))), 'PT409',
  '이미 기획서가 연결된 항목에 assign_document 거부 (사유 우회 방지)');
select is(tests.try_as(tests.u('ed'), format($$select public.repin_item(%s, %s, %s, '')$$,
  tests.id('item'), (select latest_published_rev_id from public.documents where id = tests.id('doc')::bigint), tests.id('rev_v1'))), 'PT422',
  'repin은 사유 필수');
select is(tests.try_as(tests.u('ed'), format($$select public.repin_item(%s, %s, 999999, '갱신')$$,
  tests.id('item'), (select latest_published_rev_id from public.documents where id = tests.id('doc')::bigint))), 'PT409',
  'repin은 알고 있던 기준 버전이 다르면 PT409');
select is(tests.try_as(tests.u('ed'), format($$select public.repin_item(%s, %s, %s, 'v2 반영')$$,
  tests.id('item'), (select latest_published_rev_id from public.documents where id = tests.id('doc')::bigint), tests.id('rev_v1'))), 'ok',
  'repin v1 → v2');
select is((select data->>'from_version' || '→' || (data->>'to_version') from public.change_log
           where entity_id = tests.id('item') and action = 'repin'), '1→2', 'repin 이력에 v1 → v2 기록');

-- 반영 완료에는 확정 버전 필수
select tests.put('item2', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '버전 없는 항목', 'common', 'feature', '', null)$$, tests.id('b2'))));
select is(tests.try_as(tests.u('ed'), format($$select public.update_item(%s, '버전 없는 항목', 'common', 'feature', '', 'done', null)$$, tests.id('item2'))),
  'PT422', '확정 버전이 없는 항목은 반영 완료 불가');

-- 열람자는 초안도 읽는다 (오너 결정 Q5)
select is(tests.count_as(tests.u('vw'), format($$select 1 from public.doc_revisions where document_id = %s and version_no is null$$, tests.id('doc')))::int,
  2, '열람자도 확정 전 리비전을 읽을 수 있음');

select * from finish();
