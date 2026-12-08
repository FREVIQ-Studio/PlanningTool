-- 첨부 버킷과 Storage 정책 (DESIGN.md 7.3)
-- 비공개 버킷, 10MB 상한, 이미지·PDF만. 덮어쓰기·삭제 정책 없음 (과거 리비전 보호).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('attachments', 'attachments', false, 10485760,
        array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy attachments_read on storage.objects
  for select to authenticated
  using (bucket_id = 'attachments' and (select app.is_member()));

create policy attachments_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'attachments'
    and (select app.my_role()) in ('admin', 'editor')
    and app.valid_attachment_path(name)
  );
