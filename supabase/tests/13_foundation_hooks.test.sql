select no_plan();
select tests.put('admin', tests.create_user('admin', 'admin')::text);
select tests.put('cursor', (select coalesce(max(id),0)::text from public.change_log));
select tests.put('ed', tests.create_user('editor', 'editor')::text);
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null,'dev','테스트','본문')$$));
select tests.put('build', tests.val_as(tests.u('ed'), $$select public.create_build('955.0.1')$$));
select tests.put('item', tests.val_as(tests.u('ed'), format($$select public.create_item(%s,null,'기획','dev','feature','',%s)$$,tests.id('build'),tests.id('doc'))));
select is(tests.val_as(tests.u('ed'), format('select document_id from public.item_doc_history(%s)',tests.id('item'))), tests.id('doc'), '현재 연결은 출처 후보');
select tests.try_as(tests.u('ed'), format('select public.unassign_document(%s,%L)',tests.id('item'),'교체'));
insert into public.change_log (entity_type,entity_id,action,summary,at)
select 'item',tests.id('item'),'update','이력',now()+ i * interval '1 second' from generate_series(1,210) i;
select is(tests.val_as(tests.u('ed'), format('select document_id from public.item_doc_history(%s)',tests.id('item'))),tests.id('doc'),'해제 후 200건 바깥의 문서도 출처 후보');
select is(tests.val_as(tests.u('ed'), format($$select public.get_sync_state(%s)->>'usage_level'$$,tests.id('cursor'))),'ok','공통 경량 폴링과 사용량');
select is(tests.val_as(tests.u('ed'), format($$select public.get_sync_state(%s)->>'changed_types'$$,tests.id('cursor'))),'["build", "document", "item"]','변경된 엔티티 유형');
insert into public.change_log (entity_type,entity_id,action,summary)
select 'item',tests.id('item'),'update','폴링 한도 확인' from generate_series(1,1001);
select is(tests.val_as(tests.u('ed'), format($$select public.get_sync_state(%s)->>'changed_types'$$,tests.id('cursor'))),'all','1,000행을 넘으면 all 반환');
create or replace function app.check_publish(p_revision_id bigint) returns void
language plpgsql set search_path='' as $$ begin perform app.fail('PT409','훅 호출됨'); end $$;
select is(tests.try_as(tests.u('ed'), format('select public.publish_document(%s,1,%L)',tests.id('doc'),'확정')), 'PT409','v1 확정에서 훅 호출');
create or replace function app.check_build_delete(p_build_id bigint) returns void
language plpgsql set search_path='' as $$ begin perform app.fail('PT409','훅 호출됨'); end $$;
select tests.put('empty', tests.val_as(tests.u('ed'), $$select public.create_build('955.0.2')$$));
select is(tests.try_as(tests.u('admin'), format('select public.delete_build(%s)', tests.id('empty'))), 'PT409','v1 빌드 삭제에서 훅 호출');
create or replace function app.on_item_deleting(p_item_id bigint) returns void
language plpgsql set search_path='' as $$ begin perform app.fail('PT409','훅 호출됨'); end $$;
select is(tests.try_as(tests.u('ed'), format('select public.delete_item(%s,%L)',tests.id('item'),'테스트')), 'PT409','v1 항목 삭제에서 훅 호출');
select * from finish();
