-- 읽기용 뷰와 읽기 RPC (DESIGN.md 4.3, 9.1). 모두 호출자 권한(INVOKER)으로 RLS를 그대로 받는다.

create or replace view public.v_documents with (security_invoker = true) as
select
  d.id, d.parent_id, d.sort_order, d.discipline, d.title, d.head_rev_no, d.head_rev_id,
  d.latest_published_rev_id, d.deleted_at, d.created_at, d.created_by, d.updated_at, d.updated_by,
  lp.version_no as latest_version_no,
  lp.rev_no as latest_published_rev_no,
  lp.published_at as latest_published_at,
  case
    when d.latest_published_rev_id is null then 'draft'
    when d.latest_published_rev_id = d.head_rev_id then 'published'
    else 'published_with_changes'
  end as publish_state,
  cp.display_name as created_by_name,
  up.display_name as updated_by_name,
  d.kind, hd.ai_delegator, hd.ai_delegator is not null as is_ai_author, lp.title as latest_published_title
from public.documents d
left join public.doc_revisions lp on lp.id = d.latest_published_rev_id
left join public.doc_revisions hd on hd.id = d.head_rev_id
left join public.profiles cp on cp.id = d.created_by
left join public.profiles up on up.id = d.updated_by;

create or replace view public.v_build_items with (security_invoker = true) as
select
  i.id, i.build_id, i.category_id, i.title, i.discipline, i.kind, i.status, i.scope_note,
  i.document_id, i.pinned_revision_id, i.carried_from_item_id, i.sort_order,
  i.created_at, i.created_by, i.updated_at, i.updated_by,
  b.name as build_name, b.status as build_status,
  c.name as category_name, c.sort_order as category_sort_order,
  d.title as document_title, d.deleted_at as document_deleted_at,
  pr.title as pinned_title, pr.version_no as pinned_version_no, pr.rev_no as pinned_rev_no,
  lp.id as latest_published_rev_id, lp.version_no as latest_version_no,
  (lp.id is not null and pr.id is not null and lp.id <> pr.id) as is_outdated,
  (select x.id from public.build_items x where x.carried_from_item_id = i.id) as carried_to_item_id,
  up.display_name as updated_by_name,
  d.kind as document_kind, pr.ai_delegator, pr.ai_delegator is not null as is_ai_author
from public.build_items i
left join public.builds b on b.id = i.build_id
left join public.categories c on c.id = i.category_id
left join public.documents d on d.id = i.document_id
left join public.doc_revisions pr on pr.id = i.pinned_revision_id
left join public.doc_revisions lp on lp.id = d.latest_published_rev_id
left join public.profiles up on up.id = i.updated_by;

create or replace view public.v_revisions with (security_invoker = true) as
select r.id, r.document_id, r.rev_no, r.title, r.change_note, r.created_at, r.created_by,
       r.version_no, r.published_at, r.published_by, r.publish_note, octet_length(r.content) as bytes,
       cp.display_name as created_by_name, pp.display_name as published_by_name,
       d.kind, r.ai_delegator, r.ai_delegator is not null as is_ai_author
from public.doc_revisions r
join public.documents d on d.id = r.document_id
left join public.profiles cp on cp.id = r.created_by
left join public.profiles pp on pp.id = r.published_by;

create or replace function public.get_usage_admin() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  name text;
  qualified regclass;
  n bigint;
begin
  perform app.require_role('admin');
  perform app.refresh_usage();
  result := jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'db_limit_bytes', 500 * 1048576,
    'attachment_bytes', (select coalesce(sum(size_bytes), 0) from public.attachments),
    'storage_limit_bytes', 1073741824,
    'documents', (select count(*) from public.documents where deleted_at is null),
    'revisions', (select count(*) from public.doc_revisions),
    'attachments', (select count(*) from public.attachments)
  );
  foreach name in array array['issues','comments','doc_links','acks','edit_leases'] loop
    qualified := to_regclass('public.' || name);
    if qualified is not null then
      execute format('select count(*) from %s', qualified) into n;
      result := result || jsonb_build_object(name, n);
    end if;
  end loop;
  return result;
end $$;

create function public.get_sync_state(p_since bigint) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with changes as (
    select entity_type from public.change_log where id > coalesce(p_since,0) order by id limit 1001
  )
  select jsonb_build_object(
    'last_change_id', coalesce((select max(id) from public.change_log),0),
    'changed_types', case when (select count(*) from changes) > 1000 then '"all"'::jsonb
      else coalesce((select jsonb_agg(distinct entity_type order by entity_type) from changes),'[]'::jsonb) end,
    'unread_notifications', (select count(*) from public.change_log
      where id > coalesce((select last_seen_id from public.notification_state where user_id = auth.uid()),0)
        and data->'audience' @> jsonb_build_array(auth.uid())),
    'app_meta_rev', coalesce((select greatest(extract(epoch from updated_at), coalesce(extract(epoch from last_backup_at),0),
      coalesce(extract(epoch from last_db_only_backup_at),0)) * 1000 from public.app_meta where id),0)::bigint,
    'usage_level', app.read_usage_level()
  ) where app.is_member()
$$;

revoke execute on function public.get_sync_state(bigint) from public, anon;
grant execute on function public.get_sync_state(bigint) to authenticated;
notify pgrst, 'reload schema';
