-- DESIGN-v2 6.4: 드래그 정렬 RPC (reorder_categories, reorder_items, reorder_documents) (레인 B)
select no_plan();

select tests.put('admin', tests.create_user('adm_r', 'admin')::text);
select tests.put('ed', tests.create_user('ed_r', 'editor')::text);
select tests.put('vw', tests.create_user('vw_r', 'viewer')::text);
select tests.put('ai', tests.create_user('ai_r', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
-- v0.5.0: 이 파일은 능력이 없는 AI의 거부를 검사한다(능력 부여 동작은 5x_cli 테스트).
delete from public.ai_grants where ai_user = tests.u('ai') and capability <> 'doc.write';

select tests.put('b1', tests.val_as(tests.u('ed'), $$select public.create_build('30.0.1', '정렬 테스트')$$));
select tests.put('c1', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '카테1')$$, tests.id('b1'))));
select tests.put('c2', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '카테2')$$, tests.id('b1'))));
select tests.put('c3', tests.val_as(tests.u('ed'), format($$select public.create_category(%s, '카테3')$$, tests.id('b1'))));

select tests.put('i1', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, %s, '항목1', 'dev', 'feature', '', null)$$, tests.id('b1'), tests.id('c1'))));
select tests.put('i2', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, %s, '항목2', 'dev', 'feature', '', null)$$, tests.id('b1'), tests.id('c1'))));

select tests.put('parent', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'dev', '정렬 테스트 상위 문서', '')$$));
select tests.put('d1', tests.val_as(tests.u('ed'), format($$select public.create_document(%s, 'dev', '문서1', '')$$, tests.id('parent'))));
select tests.put('d2', tests.val_as(tests.u('ed'), format($$select public.create_document(%s, 'dev', '문서2', '')$$, tests.id('parent'))));

-- 권한 검사
select is(tests.try_as(tests.u('vw'), format($$select public.reorder_categories(%s, array[%s,%s,%s])$$, tests.id('b1'), tests.id('c3'), tests.id('c1'), tests.id('c2'))), 'PT403', '뷰어 카테고리 정렬 거부');
select is(tests.try_as(tests.u('ai'), format($$select public.reorder_categories(%s, array[%s,%s,%s])$$, tests.id('b1'), tests.id('c3'), tests.id('c1'), tests.id('c2'))), 'PT403', 'AI 카테고리 정렬 거부');

-- 집합 불일치 PT409
select is(tests.try_as(tests.u('ed'), format($$select public.reorder_categories(%s, array[%s,%s])$$, tests.id('b1'), tests.id('c1'), tests.id('c2'))), 'PT409', '누락된 카테고리 집합 PT409');
select is(tests.try_as(tests.u('ed'), format($$select public.reorder_categories(%s, array[%s,%s,%s])$$, tests.id('b1'), tests.id('c1'), tests.id('c1'), tests.id('c2'))), 'PT409', '중복된 카테고리 집합 PT409');

-- 정상 정렬
select is(tests.try_as(tests.u('ed'), format($$select public.reorder_categories(%s, array[%s,%s,%s])$$, tests.id('b1'), tests.id('c3'), tests.id('c1'), tests.id('c2'))), 'ok', '카테고리 정렬 성공');
select is(
  array(select id from public.categories where build_id = tests.id('b1')::bigint order by sort_order),
  array[tests.id('c3')::bigint, tests.id('c1')::bigint, tests.id('c2')::bigint],
  '카테고리 sort_order 반영 확인'
);

select is(tests.try_as(tests.u('ed'), format($$select public.reorder_items(%s, %s, array[%s,%s])$$, tests.id('b1'), tests.id('c1'), tests.id('i2'), tests.id('i1'))), 'ok', '항목 정렬 성공');
select is(
  array(select id from public.build_items where build_id = tests.id('b1')::bigint and category_id = tests.id('c1')::bigint order by sort_order),
  array[tests.id('i2')::bigint, tests.id('i1')::bigint],
  '항목 sort_order 반영 확인'
);

select is(tests.try_as(tests.u('ed'), format($$select public.reorder_documents(%s, array[%s,%s])$$, tests.id('parent'), tests.id('d2'), tests.id('d1'))), 'ok', '문서 정렬 성공');
select is(
  array(select id from public.documents where parent_id = tests.id('parent')::bigint and deleted_at is null order by sort_order),
  array[tests.id('d2')::bigint, tests.id('d1')::bigint],
  '문서 sort_order 반영 확인'
);

-- 이력 기록 확인
select ok((select count(*) >= 3 from public.change_log where action = 'reorder'), 'reorder 이력 기록');

select * from finish();
