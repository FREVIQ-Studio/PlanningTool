-- Scope updates to the singleton cache for PostgREST sessions with safe updates enabled.
create or replace function public.register_attachment(p_document_id bigint, p_storage_path text, p_original_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  d public.documents;
  o record;
  v_id uuid;
  v_name text := left(btrim(coalesce(p_original_name, '')), 200);
begin
  d := app.lock_document(p_document_id);
  if (not app.valid_attachment_path(p_storage_path)
      and not exists (select 1 from public.attachments where storage_path = p_storage_path and document_id = p_document_id))
     or split_part(p_storage_path, '/', 2) <> p_document_id::text then
    perform app.fail('PT422', '첨부 경로가 올바르지 않습니다.');
  end if;
  select so.owner, so.owner_id, so.metadata into o
    from storage.objects so where so.bucket_id = 'attachments' and so.name = p_storage_path;
  if not found then
    perform app.fail('PT404', '업로드된 파일을 찾을 수 없습니다.');
  end if;
  if coalesce(o.owner::text, o.owner_id) is distinct from v_actor::text then
    perform app.fail('PT403', '본인이 올린 파일만 등록할 수 있습니다.');
  end if;
  v_id := substring(p_storage_path from '([0-9a-f-]{36})\.[a-z]+$')::uuid;
  if exists (select 1 from public.attachments where storage_path = p_storage_path) then
    return v_id;
  end if;
  perform pg_advisory_xact_lock(hashtext('attachment_storage_budget'));
  update app.storage_usage_cache set bytes = (select coalesce(sum(size_bytes),0) from public.attachments), measured_at = clock_timestamp()
    where id = 1 and measured_at < clock_timestamp() - interval '10 minutes';
  update app.storage_usage_cache set bytes = bytes + coalesce((o.metadata->>'size')::bigint,0) where id = 1;
  if not app.is_admin(v_actor) and app.read_usage_level() in ('limit', 'danger') then
    perform app.fail('PT507', '첨부 저장 공간 제한에 도달했습니다.');
  end if;
  if (select bytes from app.storage_usage_cache where id = 1) > 1073741824 then
    perform app.fail('PT507', '첨부 저장 공간이 가득 찼습니다.');
  end if;
  if v_name = '' then
    v_name := v_id::text;
  end if;
  insert into public.attachments (id, document_id, storage_path, original_name, mime, size_bytes, created_by)
    values (v_id, p_document_id, p_storage_path, v_name,
            coalesce(o.metadata ->> 'mimetype', 'application/octet-stream'),
            coalesce((o.metadata ->> 'size')::bigint, 0), v_actor);
  perform app.log(v_actor, 'attachment', v_id::text, 'create', format('%s에 첨부 추가: %s', d.title, v_name), null, null, p_document_id,
    jsonb_build_object('mime', o.metadata ->> 'mimetype', 'size', (o.metadata ->> 'size')::bigint));
  return v_id;
end $$;

create or replace function public.finish_orphans_admin(p_ids uuid[], p_paths text[]) returns int
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_role('admin');
  removed int;
  objects int;
  released bigint;
begin
  if coalesce(cardinality(p_ids),0) + coalesce(cardinality(p_paths),0) > 100 then
    perform app.fail('PT422', '한 번에 첨부 100개까지 정리할 수 있습니다.');
  end if;
  with deleted as (
    delete from public.attachments a where a.id = any(p_ids) and a.purging_at is not null
      and not exists (select 1 from public.revision_attachments ra where ra.attachment_id = a.id)
      and not exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = a.storage_path)
    returning size_bytes
  ) select count(*), coalesce(sum(size_bytes),0) into removed, released from deleted;
  delete from app.orphan_object_claims c where c.path = any(p_paths)
    and not exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = c.path);
  get diagnostics objects = row_count;
  if released > 0 then
    perform pg_advisory_xact_lock(hashtext('attachment_storage_budget'));
    update app.storage_usage_cache set bytes = greatest(0, bytes - released) where id = 1;
  end if;
  if removed + objects > 0 then
    perform app.log(uid, 'settings', 'attachments', 'purge_orphans', format('고아 첨부 %s개 정리', removed + objects),
      null, null, null, jsonb_build_object('attachments', removed, 'unregistered_objects', objects));
  end if;
  return removed + objects;
end $$;

notify pgrst, 'reload schema';
