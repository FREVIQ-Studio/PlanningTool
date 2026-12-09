-- v0.4.0: 이슈 설명·댓글 스크린샷 첨부
-- 기존 attachments 표를 그대로 쓴다(같은 버킷, 같은 용량 예산·고아 정리, 0.3.x 앱도 att: 이미지를 id로 내려받는다).
-- 이슈 첨부는 document_id 대신 issue_id를 채운다. 경로는 issues/<이슈 id>/<uuid>.<확장자>, 이미지만.
-- 기존 행은 모두 document_id가 있으므로 그대로 유효하다(데이터 변경 없음).

alter table public.attachments alter column document_id drop not null;
alter table public.attachments add column issue_id bigint
  references public.issues(id) on delete restrict deferrable initially deferred;
alter table public.attachments add constraint attachments_owner_check
  check ((document_id is null) <> (issue_id is null));
create index attachments_issue_idx on public.attachments (issue_id) where issue_id is not null;

-- 업로드 전 Storage 정책 검사: 회원(사람)이 살아 있는 이슈 아래에 새 이미지를 올린다. 덮어쓰기 없음.
create function app.valid_issue_attachment_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  m text[] := regexp_match(p_name, '^issues/([1-9][0-9]{0,17})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif)$');
begin
  if m is null or not app.is_member() or app.my_role() = 'ai_drafter' then return false; end if;
  if exists (select 1 from public.attachments where storage_path = p_name) then return false; end if;
  return exists (select 1 from public.issues where id = m[1]::bigint and deleted_at is null);
end $$;

create policy issue_attachments_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'attachments' and app.valid_issue_attachment_path(name));

create function public.register_issue_attachment(p_issue_id bigint, p_storage_path text, p_original_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  i public.issues;
  o record;
  v_id uuid;
  v_name text := left(btrim(coalesce(p_original_name, '')), 200);
  v_mime text;
begin
  select * into i from public.issues where id = p_issue_id for share;
  if not found or i.deleted_at is not null then perform app.fail('PT404', '이슈를 찾을 수 없습니다.'); end if;
  if p_storage_path is null
     or p_storage_path !~ '^issues/[1-9][0-9]{0,17}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif)$'
     or split_part(p_storage_path, '/', 2) <> p_issue_id::text then
    perform app.fail('PT422', '첨부 경로가 올바르지 않습니다.');
  end if;
  v_id := substring(p_storage_path from '([0-9a-f-]{36})\.[a-z]+$')::uuid;
  if exists (select 1 from public.attachments where storage_path = p_storage_path) then
    if exists (select 1 from public.attachments where storage_path = p_storage_path and issue_id = p_issue_id) then return v_id; end if;
    perform app.fail('PT422', '첨부 경로가 올바르지 않습니다.');
  end if;
  select so.owner, so.owner_id, so.metadata into o
    from storage.objects so where so.bucket_id = 'attachments' and so.name = p_storage_path;
  if not found then perform app.fail('PT404', '업로드된 파일을 찾을 수 없습니다.'); end if;
  if coalesce(o.owner::text, o.owner_id) is distinct from v_actor::text then
    perform app.fail('PT403', '본인이 올린 파일만 등록할 수 있습니다.');
  end if;
  v_mime := coalesce(o.metadata ->> 'mimetype', 'application/octet-stream');
  if v_mime not in ('image/png', 'image/jpeg', 'image/webp', 'image/gif') then
    perform app.fail('PT422', '이슈에는 이미지만 첨부할 수 있습니다.');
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
  if v_name = '' then v_name := v_id::text; end if;
  insert into public.attachments (id, document_id, issue_id, storage_path, original_name, mime, size_bytes, created_by)
    values (v_id, null, p_issue_id, p_storage_path, v_name, v_mime, coalesce((o.metadata ->> 'size')::bigint, 0), v_actor);
  perform app.log(v_actor, 'attachment', v_id::text, 'create', format('ISSUE-%s에 첨부 추가: %s', p_issue_id, v_name),
    null, i.build_id, null, jsonb_build_object('mime', v_mime, 'size', (o.metadata ->> 'size')::bigint, 'issue_id', p_issue_id));
  return v_id;
end $$;

-- ── 고아 첨부 판정: 기획서 첨부는 리비전 참조, 이슈 첨부는 설명·살아 있는 댓글의 att: 참조 ──
create function app.attachment_in_use(a public.attachments) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when a.issue_id is null then
      exists (select 1 from public.revision_attachments ra where ra.attachment_id = a.id)
    else
      exists (select 1 from public.issues i where i.id = a.issue_id and position(lower(a.id::text) in lower(i.description)) > 0)
      or exists (select 1 from public.comments c where c.target_type = 'issue' and c.target_id = a.issue_id
        and c.deleted_at is null and position(lower(a.id::text) in lower(c.body)) > 0)
  end
$$;

create or replace function app.is_orphan_object(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_admin(auth.uid()) and (
    exists (select 1 from public.attachments a where a.storage_path = p_name
      and a.purging_at > now() - interval '24 hours'
      and a.created_at <= now() - interval '7 days'
      and not app.attachment_in_use(a))
    or exists (select 1 from app.orphan_object_claims c where c.path = p_name
      and c.claimed_at > now() - interval '24 hours'
      and exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = p_name
        and o.created_at <= now() - interval '1 day')
      and not exists (select 1 from public.attachments a where a.storage_path = p_name))
  )
$$;

create or replace function public.get_orphans_admin() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  return (
    with candidates as (
      select a.id, a.storage_path as path, a.size_bytes as bytes, a.created_at
      from public.attachments a
      where a.created_at <= now() - interval '7 days'
        and (a.purging_at is null or a.purging_at <= now() - interval '24 hours')
        and not app.attachment_in_use(a)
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

create or replace function public.claim_orphans_admin(p_ids uuid[], p_paths text[]) returns setof jsonb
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
    if not app.attachment_in_use(attachment) then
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
      and not app.attachment_in_use(a)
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

revoke all on function app.valid_issue_attachment_path(text), app.attachment_in_use(public.attachments) from public, anon, authenticated;
grant execute on function app.valid_issue_attachment_path(text) to authenticated;
revoke all on function public.register_issue_attachment(bigint, text, text) from public, anon;
grant execute on function public.register_issue_attachment(bigint, text, text) to authenticated;

notify pgrst, 'reload schema';
