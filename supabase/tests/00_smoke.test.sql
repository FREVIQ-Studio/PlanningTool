select plan(2);
select ok(exists (select 1 from public.app_meta), 'app_meta 단일 행 존재');
select is((select count(*)::int from storage.buckets where id = 'attachments'), 1, 'attachments 버킷 존재');
select * from finish();
