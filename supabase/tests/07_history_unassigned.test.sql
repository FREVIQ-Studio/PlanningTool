-- 미배정 목록, 연결 안 된 기획서, 이력 불변 (DESIGN 6.2, 8장)
select plan(13);

select tests.put('ed', tests.create_user('editor', 'editor')::text);
select tests.put('vw', tests.create_user('viewer', 'viewer')::text);

select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'common', '미배정 문서', '본문')$$));
select tests.put('lonely', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'common', '연결 없는 문서', '본문')$$));
select tests.put('b', tests.val_as(tests.u('ed'), $$select public.create_build('930.0.1')$$));

-- 빌드 없는 항목, 문서 없는 항목, 확정본 없는 항목
select tests.put('i_nobuild', tests.val_as(tests.u('ed'), $$select public.create_item(null, null, '빌드 없음', 'dev', 'feature', '', null)$$));
select tests.put('i_nodoc', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '문서 없음', 'dev', 'feature', '', null)$$, tests.id('b'))));
select tests.put('i_nopin', tests.val_as(tests.u('ed'), format($$select public.create_item(%s, null, '확정본 없음', 'dev', 'feature', '', %s)$$, tests.id('b'), tests.id('doc'))));

select is(tests.val_as(tests.u('vw'), format($$select unassigned_reason from public.v_unassigned_items where id = %s$$, tests.id('i_nobuild'))), 'no_build', '빌드 미배정');
select is(tests.val_as(tests.u('vw'), format($$select unassigned_reason from public.v_unassigned_items where id = %s$$, tests.id('i_nodoc'))), 'no_document', '기획서 미연결');
select is(tests.val_as(tests.u('vw'), format($$select unassigned_reason from public.v_unassigned_items where id = %s$$, tests.id('i_nopin'))), 'no_pin', '확정본 미고정');
select ok(tests.count_as(tests.u('vw'), format($$select 1 from public.v_unlinked_documents where id = %s$$, tests.id('lonely'))) = 1, '연결 없는 기획서 목록');
select ok(tests.count_as(tests.u('vw'), format($$select 1 from public.v_unlinked_documents where id = %s$$, tests.id('doc'))) = 0, '연결된 기획서는 제외');

-- 확정하면 고정 없는 항목은 assign_document로 고정
select tests.val_as(tests.u('ed'), format($$select public.publish_document(%s, 1, '배포')$$, tests.id('doc')));
select is(tests.try_as(tests.u('ed'), format($$select public.assign_document(%s, %s, null)$$, tests.id('i_nodoc'), tests.id('doc'))), 'ok', '문서 없는 항목에 기획서 연결');
select ok(tests.count_as(tests.u('vw'), format($$select 1 from public.v_unassigned_items where id = %s$$, tests.id('i_nodoc'))) = 0, '연결 후 미배정 목록에서 빠짐');

-- 빌드 배정·빼기
select is(tests.try_as(tests.u('ed'), format($$select public.assign_item_to_build(%s, %s, null, '')$$, tests.id('i_nobuild'), tests.id('b'))), 'PT422', '빌드 배정은 사유 필수');
select is(tests.try_as(tests.u('ed'), format($$select public.assign_item_to_build(%s, %s, null, '이번 빌드에')$$, tests.id('i_nobuild'), tests.id('b'))), 'ok', '빌드 배정');
select is(tests.try_as(tests.u('ed'), format($$select public.unassign_item_from_build(%s, '다음에')$$, tests.id('i_nobuild'))), 'ok', '미배정으로 빼기');
select is((select string_agg(action, ',' order by id) from public.change_log where entity_type = 'item' and entity_id = tests.id('i_nobuild')),
  'create,assign_build,unassign_build', '항목 이력이 순서대로 남음');

-- 이력 불변
select is(tests.try($$update public.change_log set summary = '변조' where true$$), 'PT422', '이력 수정 거부 (postgres 권한)');
select is(tests.try($$delete from public.change_log where true$$), 'PT422', '이력 삭제 거부');

select * from finish();
