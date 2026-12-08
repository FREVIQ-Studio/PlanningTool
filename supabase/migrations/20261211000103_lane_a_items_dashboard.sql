alter table public.build_items add column external_url text
  check (char_length(external_url) <= 500 and external_url ~* '^https://[a-z0-9][a-z0-9.:-]*(?:[/#?][^[:space:][:cntrl:]\\]*)?$'),
  add column external_key text check (char_length(external_key) <= 40);

create function public.set_item_external_link(p_item_id bigint, p_url text, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_role('editor');
  i public.build_items := app.lock_item_for_write(p_item_id, uid);
  url text := nullif(btrim(p_url), '');
  key text := nullif(btrim(p_key), '');
begin
  if i.status = 'carried_over' then perform app.fail('PT422', '이관된 항목은 바꿀 수 없습니다.'); end if;
  if (url, key) is not distinct from (i.external_url, i.external_key) then return; end if;
  if url is not null and (char_length(url) > 500 or not (url ~* '^https://[a-z0-9][a-z0-9.:-]*(?:[/#?][^[:space:][:cntrl:]\\]*)?$'))
    or char_length(key) > 40 then
    perform app.fail('PT422', 'HTTPS 주소는 500자, 이슈 키는 40자까지 입력할 수 있습니다.');
  end if;
  update public.build_items set external_url = url, external_key = key, updated_at = now(), updated_by = uid where id = i.id;
  perform app.log(uid, 'item', i.id::text, 'update', '외부 이슈 링크 변경', null, i.build_id, i.document_id,
    jsonb_build_object('before', jsonb_build_object('external_url', i.external_url, 'external_key', i.external_key),
                       'after', jsonb_build_object('external_url', url, 'external_key', key)));
end $$;

create function public.get_build_export(p_build_id bigint) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('build', to_jsonb(b), 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', i.id, 'title', i.title, 'category_name', i.category_name,
      'scope_note', i.scope_note, 'status', i.status, 'document_id', i.document_id, 'document_kind', i.document_kind,
      'pinned_revision_id', i.pinned_revision_id, 'pinned_version_no', i.pinned_version_no)
      order by i.category_sort_order nulls last, i.sort_order, i.id)
    from public.v_build_items i where i.build_id = b.id
  ), '[]'::jsonb)) from public.builds b where b.id = p_build_id
$$;

create function public.get_dashboard_series(p_build_id bigint) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with bounds as (
    select greatest((created_at at time zone 'Asia/Seoul')::date, (now() at time zone 'Asia/Seoul')::date - 29) as first_day,
      (now() at time zone 'Asia/Seoul')::date as last_day from public.builds where id = p_build_id
  ), days as (
    select (b.first_day + n)::date as day from bounds b cross join lateral generate_series(0, b.last_day - b.first_day) n
  ), completed as (
    select entity_type, entity_id, min((at at time zone 'Asia/Seoul')::date) as day from public.change_log
    where build_id = p_build_id and ((entity_type = 'item' and action = 'status') or (entity_type = 'issue' and action = 'issue_move'))
      and data->'after'->>'status' = 'done' group by entity_type, entity_id
  )
  select jsonb_build_object('points', coalesce(jsonb_agg(jsonb_build_object('day', d.day,
    'items', (select count(*) from completed c where c.entity_type = 'item' and c.day <= d.day),
    'issues', (select count(*) from completed c where c.entity_type = 'issue' and c.day <= d.day)) order by d.day), '[]'::jsonb))
  from days d
$$;

create function public.get_lane_a_counts(p_build_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := app.actor();
begin
  return jsonb_build_object(
    'ack_pending', (select count(*) from public.build_items i where (p_build_id is null or i.build_id = p_build_id)
      and i.pinned_revision_id is not null and i.status not in ('dropped','carried_over') and uid = any(app.item_audience(i.id))
      and not exists (select 1 from public.acks a where a.user_id = uid and a.item_id = i.id and a.revision_id = i.pinned_revision_id)
      and exists (select 1 from public.change_log l where l.entity_type = 'item' and l.entity_id = i.id::text
        and l.data->'audience' @> jsonb_build_array(uid) and
        ((l.action = 'repin' and l.data->'to_revision_id' = to_jsonb(i.pinned_revision_id))
          or (l.action = 'ack' and l.data->>'requested' = 'true' and l.data->'revision_id' = to_jsonb(i.pinned_revision_id)))))
      + (select count(*) from public.documents d where d.deleted_at is null and d.latest_published_rev_id is not null
        and (p_build_id is null or exists (select 1 from public.build_items i where i.document_id = d.id and i.build_id = p_build_id))
        and not exists (select 1 from public.acks a where a.user_id = uid and not a.for_item and a.revision_id = d.latest_published_rev_id)
        and exists (select 1 from public.change_log l where l.document_id = d.id and l.action = 'publish'
          and l.entity_id = d.latest_published_rev_id::text and l.data->'audience' @> jsonb_build_array(uid))),
    'questions', (select count(*) from public.comments c
      where c.kind = 'question' and c.parent_id is null and c.resolved_at is null and c.deleted_at is null and (
        c.target_type = 'revision' and exists (select 1 from public.documents d
          where d.deleted_at is null and c.target_id in (d.head_rev_id, d.latest_published_rev_id))
        or c.target_type = 'item' and exists (select 1 from public.build_items i
          where i.id = c.target_id and (p_build_id is null or i.build_id = p_build_id)))),
    'ai_drafts', (select count(*) from public.documents d join public.doc_revisions r on r.id = d.head_rev_id
      where d.deleted_at is null and r.ai_delegator is not null and r.version_no is null)
  );
end $$;

-- Extend the existing home projection with an AI flag, keeping raw audit data out of the response.
create or replace function public.get_home() returns jsonb
language sql stable security invoker set search_path = '' as $$
  with cur as (
    select b.* from public.builds b where b.status = 'active'
    order by b.ver_major desc, b.ver_minor desc, b.ver_patch desc, (b.ver_suffix is not null) desc, b.created_at desc, b.id desc
    limit 1
  ), nxt as (
    select b.* from public.builds b where b.status = 'planned'
    order by b.ver_major, b.ver_minor, b.ver_patch, (b.ver_suffix is not null), b.created_at, b.id
    limit 1
  )
  select jsonb_build_object(
    'current_build', (select jsonb_build_object(
        'id', c.id, 'name', c.name, 'title', c.title, 'target_date', c.target_date,
        'counts', (select jsonb_object_agg(s.status, s.n) from (
                     select i.status, count(*) n from public.build_items i where i.build_id = c.id group by i.status) s),
        'open_by_discipline', (select jsonb_object_agg(s.discipline, s.n) from (
                     select i.discipline, count(*) n from public.build_items i
                     where i.build_id = c.id and i.status in ('todo', 'in_progress') group by i.discipline) s),
        'outdated', (select count(*) from public.v_build_items v where v.build_id = c.id and v.is_outdated
                       and v.status in ('todo', 'in_progress')))
      from cur c),
    'next_build', (select jsonb_build_object('id', n.id, 'name', n.name, 'title', n.title, 'target_date', n.target_date,
        'items', (select count(*) from public.build_items i where i.build_id = n.id)) from nxt n),
    'recent_changes', (select coalesce(jsonb_agg((to_jsonb(r) - 'data')
        || jsonb_build_object('by_ai', coalesce(r.data->>'by_ai' = 'true', false)) order by r.at desc, r.id desc), '[]'::jsonb)
      from (select * from public.v_change_log order by at desc, id desc limit 20) r),
    'unassigned_count', (select count(*) from public.v_unassigned_items)
  )
  where (select auth.uid()) is not null
$$;

create function public.list_ai_delegates_admin() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  return coalesce((select jsonb_object_agg(id::text, delegate_of) from public.profiles where is_ai), '{}'::jsonb);
end $$;

-- Approximation from DESIGN-v2 12.2. Storage downloads are measured by Supabase.
create function public.get_egress_estimate_admin() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  elapsed_month_days int := extract(day from now() at time zone 'Asia/Seoul');
  members bigint;
  events bigint;
begin
  perform app.require_role('admin');
  select count(*) into members from public.profiles where status = 'active' and not is_ai and not must_change_password;
  select count(*) into events from public.change_log where
    at >= date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
  return jsonb_build_object('bytes', members * (elapsed_month_days * 8 * 60 * 400 + events * 30000),
    'limit_bytes', 5000000000::bigint);
end $$;

revoke all on function public.set_item_external_link(bigint,text,text), public.get_build_export(bigint),
  public.get_dashboard_series(bigint), public.get_lane_a_counts(bigint), public.list_ai_delegates_admin(),
  public.get_egress_estimate_admin() from public, anon;
grant execute on function public.set_item_external_link(bigint,text,text), public.get_build_export(bigint),
  public.get_dashboard_series(bigint), public.get_lane_a_counts(bigint), public.list_ai_delegates_admin(),
  public.get_egress_estimate_admin() to authenticated;
