-- v0.3.1: Windows 알림(토스트)
-- 1) 알림마다 종류(kind)를 붙여 돌려주는 get_notifications_v2. 앱은 종류별 켜기/끄기 설정으로 거른다.
-- 2) 사용자별 Windows 알림 설정(notification_state.desktop_prefs)과 읽기·저장 RPC.
-- 기존 get_notifications·get_sync_state는 바꾸지 않는다(0.2/0.3 앱 호환).

alter table public.notification_state
  add column desktop_prefs jsonb not null default '{}'::jsonb
    check (jsonb_typeof(desktop_prefs) = 'object' and octet_length(desktop_prefs::text) <= 1000);

-- 종류: mention(나를 멘션한 댓글), assign(나를 담당자로 지정), comment(그 밖의 댓글),
--       schedule(마감일 변경), publish(확정·변경·열람 요청·AI 초안), issue(그 밖의 이슈 변경)
create function app.notification_kind(p_log public.change_log, p_uid uuid) returns text
language plpgsql stable set search_path = '' as $$
declare
  before_assignee text := p_log.data->'before'->>'assignee_id';
  after_assignee text := p_log.data->'after'->>'assignee_id';
begin
  if p_log.entity_type = 'comment' then
    if p_log.entity_id ~ '^[1-9][0-9]{0,18}$' and exists (
      select 1 from public.comments c
      where c.id = p_log.entity_id::numeric and c.deleted_at is null
        and position(lower('](' || p_uid::text || ')') in lower(c.body)) > 0
    ) then
      return 'mention';
    end if;
    return 'comment';
  end if;
  if p_log.entity_type in ('document', 'issue') and after_assignee = p_uid::text
     and before_assignee is distinct from after_assignee then
    return 'assign';
  end if;
  if p_log.action = 'set_doc_plan'
     or (p_log.entity_type = 'issue' and p_log.data->'before' ? 'due_date'
         and p_log.data->'before'->'due_date' is distinct from p_log.data->'after'->'due_date') then
    return 'schedule';
  end if;
  if p_log.entity_type = 'issue' then
    return 'issue';
  end if;
  return 'publish';
end $$;

-- p_after보다 새 알림을 최신순으로 돌려준다(p_after가 null이면 최신부터). 열은 get_notifications 뒤에 kind만 더한다.
create function public.get_notifications_v2(p_after bigint, p_limit int) returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := app.actor();
  watermark bigint := coalesce((select last_seen_id from public.notification_state where user_id = uid), 0);
begin
  return query select jsonb_build_object(
    'id', l.id, 'at', l.at, 'action', l.action, 'entity_type', l.entity_type, 'entity_id', l.entity_id::bigint,
    'summary', l.summary, 'actor_name', p.display_name, 'by_ai', coalesce(l.data->>'by_ai' = 'true', false),
    'seen', l.id <= watermark, 'path', app.notification_path(l), 'kind', app.notification_kind(l, uid))
    from public.change_log l left join public.profiles p on p.id = l.actor_id
    where (p_after is null or l.id > p_after) and l.data->'audience' @> jsonb_build_array(uid)
      and app.notification_path(l) is not null
    order by l.id desc limit greatest(1, least(coalesce(p_limit, 25), 100));
end $$;

create function public.get_my_notification_prefs() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select desktop_prefs from public.notification_state where user_id = app.actor()), '{}'::jsonb)
$$;

-- p: {"enabled": bool, "kinds": {"mention": bool, ...}} — 모르는 키·잘못된 값은 거절한다.
create function public.save_my_notification_prefs(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_human();
  k text;
begin
  if p is null or jsonb_typeof(p) <> 'object'
     or exists (select 1 from jsonb_object_keys(p) x where x not in ('enabled', 'kinds'))
     or (p ? 'enabled' and jsonb_typeof(p->'enabled') <> 'boolean')
     or (p ? 'kinds' and jsonb_typeof(p->'kinds') <> 'object') then
    perform app.fail('PT422', '알림 설정 형식이 올바르지 않습니다.');
  end if;
  if p ? 'kinds' then
    for k in select jsonb_object_keys(p->'kinds') loop
      if k not in ('mention', 'assign', 'comment', 'schedule', 'publish', 'issue')
         or jsonb_typeof(p->'kinds'->k) <> 'boolean' then
        perform app.fail('PT422', '알림 종류가 올바르지 않습니다.');
      end if;
    end loop;
  end if;
  insert into public.notification_state (user_id, desktop_prefs) values (uid, p)
  on conflict (user_id) do update set desktop_prefs = excluded.desktop_prefs, updated_at = now();
end $$;

revoke all on function app.notification_kind(public.change_log, uuid) from public, anon, authenticated;
revoke all on function public.get_notifications_v2(bigint, int), public.get_my_notification_prefs(),
  public.save_my_notification_prefs(jsonb) from public, anon;
grant execute on function public.get_notifications_v2(bigint, int), public.get_my_notification_prefs(),
  public.save_my_notification_prefs(jsonb) to authenticated;
