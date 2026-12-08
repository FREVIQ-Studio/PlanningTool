-- 첨부 업로드 정책과 등록 (DESIGN 7.3)
-- storage.objects에 직접 INSERT해 Storage API 업로드를 흉내 낸다 (같은 RLS 정책을 탄다).
select plan(9);

select tests.put('ed', tests.create_user('editor', 'editor')::text);
select tests.put('ed2', tests.create_user('editor2', 'editor')::text);
select tests.put('vw', tests.create_user('viewer', 'viewer')::text);
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document(null, 'art3d', '첨부 문서', '본문')$$));
select tests.put('att', gen_random_uuid()::text);
select tests.put('path', format('docs/%s/%s.png', tests.id('doc'), tests.id('att')));

select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', '%s', '%s', '{"mimetype":"image/png","size":10}')$$, tests.id('path'), tests.u('vw'))), '42501',
  '열람자는 업로드 불가');
select is(tests.try_as(tests.u('ed'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', 'docs/%s/../x.png', '%s', '{}')$$, tests.id('doc'), tests.u('ed'))), '42501',
  '정해진 경로 형식이 아니면 업로드 불가');
select is(tests.try_as(tests.u('ed'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', '%s', '%s', '{"mimetype":"image/png","size":10}')$$, tests.id('path'), tests.u('ed'))), 'ok',
  '작성자는 업로드 가능');
select is(tests.try_as(tests.u('ed'), format($$update storage.objects set metadata = '{}' where name = '%s'$$, tests.id('path'))), 'ok',
  '덮어쓰기 시도는 오류 없이 0행 (update 정책 없음)');
select is((select metadata->>'mimetype' from storage.objects where name = tests.id('path')), 'image/png', '파일 메타데이터는 그대로');

select is(tests.try_as(tests.u('ed2'), format($$select public.register_attachment(%s, '%s', 'a.png')$$, tests.id('doc'), tests.id('path'))), 'PT403',
  '남이 올린 파일은 등록 불가');
select is(tests.val_as(tests.u('ed'), format($$select public.register_attachment(%s, '%s', 'a.png')$$, tests.id('doc'), tests.id('path'))), tests.id('att'),
  '본인 파일 등록 → 첨부 id 반환');
select is((select mime || ':' || size_bytes from public.attachments where id = tests.id('att')::uuid), 'image/png:10',
  'MIME·크기는 storage.objects에서 서버가 읽음');
select ok(tests.count_as(tests.u('vw'), format($$select 1 from storage.objects where name = '%s'$$, tests.id('path'))) = 1,
  '열람자는 첨부를 읽을 수 있음');

select * from finish();
