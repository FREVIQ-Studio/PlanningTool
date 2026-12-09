-- v0.3.4: 알림 하나씩 읽음 처리, 새 알림 즉시 반영(Realtime)
-- 1) 지금까지는 "모두 읽음"(last_seen_id 워터마크)만 있어 알림을 눌러 확인해도 안 읽음으로 남았다.
--    알림별 읽음 표(notification_reads)와 mark_notification_read를 더하고, 기존 RPC의 seen·안 읽은 개수가 이를 반영한다.
--    시그니처와 열은 그대로 둔다(0.3.3 이하 앱도 읽음 상태를 같이 본다).
-- 2) change_log INSERT를 Realtime으로 알려 앱이 60초 폴링을 기다리지 않고 바로 동기화 상태를 다시 읽는다.
--    change_log는 이미 회원이 읽을 수 있는 표(members_read)라 Realtime이 새로 보여 주는 내용은 없다.

create table public.notification_reads (
  user_id uuid not null references public.profiles(id),
  log_id bigint not null references public.change_log(id),
  read_at timestamptz not null default now(),
  primary key (user_id, log_id)
);
alter table public.notification_reads enable row level security;
create policy notification_reads_self on public.notification_reads for select to authenticated
  using (user_id = (select auth.uid()) and (select app.is_member()));
revoke all on public.notification_reads from public, anon, authenticated;
grant select on public.notification_reads to authenticated;

create function app.notification_seen(p_uid uuid, p_log_id bigint, p_watermark bigint) returns boolean
language sql stable set search_path = '' as $$
  select p_log_id <= p_watermark
    or exists (select 1 from public.notification_reads r where r.user_id = p_uid and r.log_id = p_log_id)
$$;

create function public.mark_notification_read(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := app.require_human();
begin
  if not exists (select 1 from public.change_log l where l.id = p_id
      and l.data->'audience' @> jsonb_build_array(uid) and app.notification_path(l) is not null) then
    perform app.fail('PT404', '표시할 알림을 찾을 수 없습니다.');
  end if;
  if p_id <= coalesce((select last_seen_id from public.notification_state where user_id = uid), 0) then
    return;
  end if;
  insert into public.notification_reads (user_id, log_id) values (uid, p_id) on conflict do nothing;
end $$;

-- 모두 읽음: 워터마크를 올리고 그 아래의 개별 읽음 행은 지운다
create or replace function public.mark_notifications_seen(p_last_id bigint) returns void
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
  delete from public.notification_reads where user_id = uid and log_id <= p_last_id;
end $$;

create or replace function public.get_notifications(p_before bigint, p_limit int) returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := app.actor();
  watermark bigint := coalesce((select last_seen_id from public.notification_state where user_id = uid), 0);
begin
  return query select jsonb_build_object(
    'id', l.id, 'at', l.at, 'action', l.action, 'entity_type', l.entity_type, 'entity_id', l.entity_id::bigint,
    'summary', l.summary, 'actor_name', p.display_name, 'by_ai', coalesce(l.data->>'by_ai' = 'true', false),
    'seen', app.notification_seen(uid, l.id, watermark), 'path', app.notification_path(l))
    from public.change_log l left join public.profiles p on p.id = l.actor_id
    where (p_before is null or l.id < p_before) and l.data->'audience' @> jsonb_build_array(uid)
      and app.notification_path(l) is not null
    order by l.id desc limit greatest(1, least(coalesce(p_limit, 25), 100));
end $$;

create or replace function public.get_notifications_v2(p_after bigint, p_limit int) returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := app.actor();
  watermark bigint := coalesce((select last_seen_id from public.notification_state where user_id = uid), 0);
begin
  return query select jsonb_build_object(
    'id', l.id, 'at', l.at, 'action', l.action, 'entity_type', l.entity_type, 'entity_id', l.entity_id::bigint,
    'summary', l.summary, 'actor_name', p.display_name, 'by_ai', coalesce(l.data->>'by_ai' = 'true', false),
    'seen', app.notification_seen(uid, l.id, watermark), 'path', app.notification_path(l), 'kind', app.notification_kind(l, uid))
    from public.change_log l left join public.profiles p on p.id = l.actor_id
    where (p_after is null or l.id > p_after) and l.data->'audience' @> jsonb_build_array(uid)
      and app.notification_path(l) is not null
    order by l.id desc limit greatest(1, least(coalesce(p_limit, 25), 100));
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
        and l.data->'audience' @> jsonb_build_array(auth.uid()) and app.notification_path(l) is not null
        and not exists (select 1 from public.notification_reads r where r.user_id = auth.uid() and r.log_id = l.id)),
    'app_meta_rev', coalesce((select greatest(extract(epoch from updated_at), coalesce(extract(epoch from last_backup_at),0),
      coalesce(extract(epoch from last_db_only_backup_at),0)) * 1000 from public.app_meta where id),0)::bigint,
    'usage_level', app.read_usage_level()
  ) where app.is_member()
$$;

revoke all on function app.notification_seen(uuid, bigint, bigint) from public, anon, authenticated;
revoke all on function public.mark_notification_read(bigint) from public, anon;
grant execute on function public.mark_notification_read(bigint) to authenticated;

-- Realtime: 실제 Supabase에만 있는 게시(publication)에 change_log를 더한다(오프라인 검증 DB에는 없음)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
       and schemaname = 'public' and tablename = 'change_log') then
    alter publication supabase_realtime add table public.change_log;
  end if;
end $$;
