-- The event row carries the audience at write time, including writes from v1 clients.
create function app.item_audience(p_item bigint) returns uuid[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(p.id), '{}'::uuid[])
  from public.build_items i join public.profiles p on
    (p.discipline = i.discipline or (i.discipline = 'common' and p.discipline is not null))
  where i.id = p_item and p.status = 'active' and not p.is_ai and not p.must_change_password
$$;

create function app.notification_audience() returns trigger
language plpgsql set search_path = '' as $$
declare
  recipients uuid[] := '{}'::uuid[];
  extra uuid[] := '{}'::uuid[];
  c public.comments;
begin
  if new.action in ('create','save_revision') and new.data->>'by_ai' = 'true' then
    recipients := array[(new.data->>'delegator')::uuid];
  elsif new.action = 'publish' and new.document_id is not null then
    select array_agg(distinct member) into extra
    from public.build_items i cross join lateral unnest(app.item_audience(i.id)) member
    where i.document_id = new.document_id;
  elsif new.entity_type = 'item' and (new.action = 'repin' or
    (new.action = 'ack' and new.data->>'requested' = 'true')) then
    extra := app.item_audience(new.entity_id::bigint);
    if new.action = 'repin' then
      recipients := app.audience_extra('item', new.entity_id::bigint);
    end if;
  elsif new.entity_type = 'comment' and new.action = 'comment' and new.data ? 'target_type' then
    select * into c from public.comments where id = new.entity_id::bigint;
    if c.target_type = 'revision' then
      select array[d.created_by, r.created_by] into recipients
      from public.doc_revisions r join public.documents d on d.id = r.document_id where r.id = c.target_id;
    elsif c.target_type = 'item' then
      select array[created_by] into recipients from public.build_items where id = c.target_id;
    elsif c.target_type = 'issue' then
      recipients := app.audience_extra('issue', c.target_id);
    end if;
    recipients := recipients || array(
      select created_by from public.comments
      where (id = c.parent_id or parent_id = c.parent_id) and deleted_at is null
    ) || array(
      select (m)[1]::uuid from regexp_matches(c.body,
        '@\[[^]\r\n]{1,200}\]\(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)', 'gi') m
    );
  else
    return new;
  end if;

  if new.action = 'publish' or new.data->>'by_ai' = 'true' then
    recipients := recipients || array(
      select distinct created_by from public.doc_revisions where document_id = new.document_id
    );
  end if;

  new.data := coalesce(new.data, '{}'::jsonb) || jsonb_build_object('audience', array(
    select p.id from public.profiles p
    where (p.id = any(recipients) or p.id = any(extra))
      and p.id is distinct from new.actor_id
      and p.status = 'active' and not p.is_ai and not p.must_change_password
    order by coalesce(p.id = any(recipients), false) desc, p.id limit 50
  ));
  return new;
end $$;

create trigger lane_a_snapshot_audience before insert on public.change_log
for each row execute function app.notification_audience();

create function app.notification_path(p_log public.change_log) returns text
language plpgsql stable set search_path = '' as $$
declare
  target text := p_log.entity_type;
  target_pk bigint;
  revision record;
  issue_visible boolean;
begin
  if p_log.entity_id !~ '^[1-9][0-9]{0,18}$' then return null; end if;
  if p_log.entity_id::numeric > 9223372036854775807 then return null; end if;
  target_pk := p_log.entity_id::bigint;
  if target = 'comment' then
    select c.target_type, c.target_id into target, target_pk
    from public.comments c where c.id = target_pk and c.deleted_at is null;
  end if;
  if target = 'revision' then
    select d.id, r.version_no, r.id as revision_id into revision
    from public.doc_revisions r join public.documents d on d.id = r.document_id
    where r.id = target_pk and d.deleted_at is null;
    if found then
      return format('/docs/%s%s%s', revision.id,
        case when revision.version_no is null then '?tab=draft&rev=' || revision.revision_id else '/v/' || revision.version_no end,
        case when p_log.entity_type = 'comment' then '#comment-' || p_log.entity_id else '' end);
    end if;
  elsif target = 'document' and exists (select 1 from public.documents where id = target_pk and deleted_at is null) then
    return '/docs/' || target_pk || '?tab=draft';
  elsif target = 'item' and exists (select 1 from public.build_items where id = target_pk) then
    return '/items/' || target_pk || case when p_log.entity_type = 'comment' then '#comment-' || p_log.entity_id else '' end;
  elsif target = 'issue' and to_regclass('public.issues') is not null then
    execute 'select exists (select 1 from public.issues where id = $1 and deleted_at is null)'
      into issue_visible using target_pk;
    if issue_visible then return '/issues/' || target_pk; end if;
  end if;
  return null;
end $$;

create function public.get_notifications(p_before bigint, p_limit int) returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := app.actor();
  watermark bigint := coalesce((select last_seen_id from public.notification_state where user_id = uid), 0);
begin
  return query select jsonb_build_object(
    'id', l.id, 'at', l.at, 'action', l.action, 'entity_type', l.entity_type, 'entity_id', l.entity_id::bigint,
    'summary', l.summary, 'actor_name', p.display_name, 'by_ai', coalesce(l.data->>'by_ai' = 'true', false),
    'seen', l.id <= watermark, 'path', app.notification_path(l))
    from public.change_log l left join public.profiles p on p.id = l.actor_id
    where (p_before is null or l.id < p_before) and l.data->'audience' @> jsonb_build_array(uid)
      and app.notification_path(l) is not null
    order by l.id desc limit greatest(1, least(coalesce(p_limit, 25), 100));
end $$;

create function public.mark_notifications_seen(p_last_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := app.require_human();
begin
  if not exists (select 1 from public.change_log l where l.id = p_last_id
      and l.data->'audience' @> jsonb_build_array(uid) and app.notification_path(l) is not null) then
    perform app.fail('PT404', '표시할 알림을 찾을 수 없습니다.');
  end if;
  insert into public.notification_state (user_id, last_seen_id) values (uid, p_last_id)
  on conflict (user_id) do update set last_seen_id = excluded.last_seen_id, updated_at = now()
    where public.notification_state.last_seen_id < excluded.last_seen_id;
end $$;

create or replace function public.get_sync_state(p_since bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  with changes as (
    select entity_type from public.change_log where id > coalesce(p_since,0) order by id limit 1001
  )
  select jsonb_build_object(
    'last_change_id', coalesce((select max(id) from public.change_log),0),
    'changed_types', case when (select count(*) from changes) > 1000 then '"all"'::jsonb
      else coalesce((select jsonb_agg(distinct entity_type order by entity_type) from changes),'[]'::jsonb) end,
    'unread_notifications', (select count(*) from public.change_log l
      where l.id > coalesce((select last_seen_id from public.notification_state where user_id = auth.uid()),0)
        and l.data->'audience' @> jsonb_build_array(auth.uid()) and app.notification_path(l) is not null),
    'app_meta_rev', coalesce((select greatest(extract(epoch from updated_at), coalesce(extract(epoch from last_backup_at),0),
      coalesce(extract(epoch from last_db_only_backup_at),0)) * 1000 from public.app_meta where id),0)::bigint,
    'usage_level', app.read_usage_level()
  ) where app.is_member()
$$;

revoke all on function app.item_audience(bigint), app.notification_audience(), app.notification_path(public.change_log)
  from public, anon, authenticated;
revoke all on function public.get_notifications(bigint, int), public.mark_notifications_seen(bigint) from public, anon;
grant execute on function public.get_notifications(bigint, int), public.mark_notifications_seen(bigint) to authenticated;
