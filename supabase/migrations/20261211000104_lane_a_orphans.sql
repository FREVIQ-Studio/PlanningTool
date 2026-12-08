-- Upload-only objects need a claim as well: registration and claiming use the same path lock.
create table app.orphan_object_claims (
  path text primary key,
  claimed_at timestamptz not null
);
revoke all on app.orphan_object_claims from public, anon, authenticated;

create function app.check_unclaimed_attachment() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('orphan:' || new.storage_path, 0));
  if exists (select 1 from app.orphan_object_claims where path = new.storage_path
      and claimed_at > now() - interval '24 hours') then
    perform app.fail('PT409', '정리 중인 첨부입니다. 파일을 다시 업로드하세요.');
  end if;
  if auth.uid() is not null and not exists (select 1 from storage.objects where bucket_id = 'attachments' and name = new.storage_path) then
    perform app.fail('PT404', '업로드된 파일을 찾을 수 없습니다.');
  end if;
  return new;
end $$;
create trigger lane_a_check_unclaimed_attachment before insert on public.attachments
for each row execute function app.check_unclaimed_attachment();

-- The 0-stage save guard delegates attachment extraction to the selected document kind.
-- A stale claim no longer blocks saving if the Storage object survived the previous run.
create or replace function app.sync_revision_attachments(p_revision_id bigint, p_document_id bigint, p_content text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_refs uuid[] := app.attachment_refs((select kind from public.documents where id = p_document_id), p_content);
  v_missing uuid;
begin
  perform 1 from public.attachments where id = any(v_refs) order by id for share;
  if exists (select 1 from public.attachments a where a.id = any(v_refs) and a.purging_at is not null and
      (a.purging_at > now() - interval '24 hours' or not exists (
        select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = a.storage_path))) then
    perform app.fail('PT409', '정리 중이거나 Storage에서 삭제된 첨부가 있습니다.');
  end if;
  select r into v_missing from unnest(v_refs) r
  where not exists (select 1 from public.attachments a where a.id = r and a.document_id = p_document_id)
  limit 1;
  if v_missing is not null then
    perform app.fail('PT422', format('본문이 이 문서에 등록되지 않은 첨부(%s)를 참조합니다.', v_missing));
  end if;
  insert into public.revision_attachments (revision_id, attachment_id, document_id)
  select p_revision_id, r, p_document_id from unnest(v_refs) r;
end $$;

create function app.is_orphan_object(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_admin(auth.uid()) and (
    exists (select 1 from public.attachments a where a.storage_path = p_name
      and a.purging_at > now() - interval '24 hours'
      and a.created_at <= now() - interval '7 days'
      and not exists (select 1 from public.revision_attachments ra where ra.attachment_id = a.id))
    or exists (select 1 from app.orphan_object_claims c where c.path = p_name
      and c.claimed_at > now() - interval '24 hours'
      and exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = p_name
        and o.created_at <= now() - interval '1 day')
      and not exists (select 1 from public.attachments a where a.storage_path = p_name))
  )
$$;
create policy attachments_orphan_delete on storage.objects for delete to authenticated
using (bucket_id = 'attachments' and app.is_orphan_object(name));

create function public.get_orphans_admin() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  return (
    with candidates as (
      select a.id, a.storage_path as path, a.size_bytes as bytes, a.created_at
      from public.attachments a
      where a.created_at <= now() - interval '7 days'
        and (a.purging_at is null or a.purging_at <= now() - interval '24 hours')
        and not exists (select 1 from public.revision_attachments ra where ra.attachment_id = a.id)
      union all
      select null::uuid, o.name, coalesce((o.metadata->>'size')::bigint, 0), o.created_at
      from storage.objects o where o.bucket_id = 'attachments' and o.created_at <= now() - interval '1 day'
        and not exists (select 1 from public.attachments a where a.storage_path = o.name)
        and not exists (select 1 from app.orphan_object_claims c where c.path = o.name and c.claimed_at > now() - interval '24 hours')
    )
    select jsonb_build_object('count', count(*), 'bytes', coalesce(sum(bytes),0), 'candidates',
      coalesce((select jsonb_agg(to_jsonb(c)) from (
        select id, path from candidates order by created_at, path limit 100
      ) c), '[]'::jsonb))
    from candidates
  );
end $$;

create function public.claim_orphans_admin(p_ids uuid[], p_paths text[]) returns setof jsonb
language plpgsql security definer set search_path = '' as $$
declare
  attachment public.attachments;
  object_path text;
begin
  perform app.require_role('admin');
  if coalesce(cardinality(p_ids),0) + coalesce(cardinality(p_paths),0) > 100 then
    perform app.fail('PT422', '한 번에 첨부 100개까지 정리할 수 있습니다.');
  end if;
  delete from app.orphan_object_claims where claimed_at <= now() - interval '24 hours';
  for attachment in select * from public.attachments where id = any(p_ids)
    and created_at <= now() - interval '7 days' and (purging_at is null or purging_at <= now() - interval '24 hours')
    order by id for update skip locked
  loop
    if not exists (select 1 from public.revision_attachments where attachment_id = attachment.id) then
      update public.attachments set purging_at = now() where id = attachment.id;
      return next jsonb_build_object('id', attachment.id, 'path', attachment.storage_path);
    else
      update public.attachments set purging_at = null where id = attachment.id;
    end if;
  end loop;
  for object_path in select distinct path from unnest(p_paths) path order by path loop
    if pg_try_advisory_xact_lock(hashtextextended('orphan:' || object_path, 0)) and
      exists (select 1 from storage.objects where bucket_id = 'attachments' and name = object_path and created_at <= now() - interval '1 day') and
      not exists (select 1 from public.attachments where storage_path = object_path) then
      insert into app.orphan_object_claims (path, claimed_at) values (object_path, now()) on conflict do nothing;
      if found then return next jsonb_build_object('id', null, 'path', object_path); end if;
    end if;
  end loop;
end $$;

create function public.finish_orphans_admin(p_ids uuid[], p_paths text[]) returns int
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
    update app.storage_usage_cache set bytes = greatest(0, bytes - released);
  end if;
  if removed + objects > 0 then
    perform app.log(uid, 'settings', 'attachments', 'purge_orphans', format('고아 첨부 %s개 정리', removed + objects),
      null, null, null, jsonb_build_object('attachments', removed, 'unregistered_objects', objects));
  end if;
  return removed + objects;
end $$;

revoke all on function app.check_unclaimed_attachment(), app.is_orphan_object(text) from public, anon, authenticated;
grant execute on function app.is_orphan_object(text) to authenticated;
revoke all on function public.get_orphans_admin(), public.claim_orphans_admin(uuid[],text[]),
  public.finish_orphans_admin(uuid[],text[]) from public, anon;
grant execute on function public.get_orphans_admin(), public.claim_orphans_admin(uuid[],text[]),
  public.finish_orphans_admin(uuid[],text[]) to authenticated;

notify pgrst, 'reload schema';
