select plan(15);
select tests.put('admin', tests.create_user('admin','admin')::text);
select tests.put('editor', tests.create_user('editor','editor')::text);
select tests.put('doc', tests.val_as(tests.u('editor'), $$select public.create_document(null,'common','Attachment test','')$$));
select tests.put('old', gen_random_uuid()::text);
select tests.put('recent', gen_random_uuid()::text);
select tests.put('object', gen_random_uuid()::text);
select tests.put('object_path', format('docs/%s/%s.png', tests.id('doc'), tests.id('object')));
select tests.put('old_path', format('docs/%s/%s.png', tests.id('doc'), tests.id('old')));

insert into public.attachments (id, document_id, storage_path, original_name, mime, size_bytes, created_by, created_at)
select tests.id(k)::uuid, tests.id('doc')::bigint, format('docs/%s/%s.png', tests.id('doc'), tests.id(k)),
  k || '.png', 'image/png', 100, tests.u('editor'), now() - (days || ' days')::interval
from (values ('old', 8), ('recent', 2)) v(k, days);
insert into storage.objects (bucket_id, name, owner_id, metadata, created_at)
values ('attachments', tests.id('object_path'), tests.u('editor')::text, '{"size":100,"mimetype":"image/png"}', now() - interval '2 days');

select is(tests.try_as(tests.u('editor'), $$select public.get_orphans_admin()$$), 'PT403', '관리자만 고아 후보를 확인한다');
select is(tests.try_as(tests.u('editor'), $$select public.get_egress_estimate_admin()$$), 'PT403', '관리자만 사용량 근사를 조회한다');
select is(tests.val_as(tests.u('admin'), $$select public.get_egress_estimate_admin()->>'limit_bytes'$$), '5000000000', '월 전송량 한도');
select is(tests.val_as(tests.u('admin'), $$select public.get_orphans_admin()->>'count'$$), '2', '오래된 미등록 객체와 미사용 행만 후보에 포함한다');
select is(tests.val_as(tests.u('admin'), $$select public.get_orphans_admin()->>'bytes'$$), '200', '고아 후보 바이트 합계');
select is(tests.count_as(tests.u('admin'), format($$select * from public.claim_orphans_admin(array[%L::uuid,%L::uuid], array[%L])$$,
  tests.id('old'), tests.id('recent'), tests.id('object_path'))), 2::bigint, '정리 후보만 선점한다');
select is(tests.val_as(tests.u('admin'), format($$select app.is_orphan_object(%L)$$, tests.id('object_path'))), 'true', 'Storage 정책은 관리자에게 선점한 객체를 허용한다');
select is(tests.val_as(tests.u('editor'), format($$select app.is_orphan_object(%L)$$, tests.id('object_path'))), 'false', '작성자는 삭제 정책을 통과하지 못한다');
select is(tests.try_as(tests.u('editor'), format($$select public.register_attachment(%s,%L,'raw.png')$$, tests.id('doc'), tests.id('object_path'))),
  'PT409', '선점 중인 객체를 등록할 수 없다');
select is(tests.try_as(tests.u('editor'), format($$select public.save_document(%s,1,'Attachment test','![](att:%s)',null)$$, tests.id('doc'), tests.id('old'))),
  'PT409', '선점 중인 첨부를 새 리비전이 참조할 수 없다');
select is(tests.val_as(tests.u('admin'), format($$select public.finish_orphans_admin(array[%L::uuid],array[%L])$$, tests.id('old'), tests.id('object_path'))),
  '1', 'Storage에서 사라진 행만 확정 삭제한다');
select is((select count(*) from public.attachments where id = tests.id('old')::uuid), 0::bigint, '객체 없는 선점 행을 지운다');
select is((select count(*) from public.change_log where action = 'purge_orphans' and actor_id = tests.u('admin')),
  1::bigint, '정리를 이력에 기록한다');
update app.orphan_object_claims set claimed_at = now() - interval '25 hours' where path = tests.id('object_path');
select is(tests.val_as(tests.u('admin'), format($$select app.is_orphan_object(%L)$$, tests.id('object_path'))), 'false', '만료된 선점은 삭제를 허용하지 않는다');
select is(tests.try_as(tests.u('editor'), format($$select public.register_attachment(%s,%L,'raw.png')$$, tests.id('doc'), tests.id('object_path'))),
  'ok', '만료된 객체 선점은 등록을 막지 않는다');
select * from finish();
