-- 메신저 티켓 발급 검사와 명부 (docs/design/messenger-design.md 4.3, 5.3)
--
-- Edge Function messenger-ticket이 service 역할로 public.app_messenger_ticket_check(호출자)를 부른다.
-- 이 함수는 호출자가 메신저를 쓸 수 있는지 검사하고(활성, 임시 비밀번호 아님, AI면 유효한 위임자), 시간당 60회로 묶은 뒤
-- 명부(구성원 전원)와 엄격히 커지는 dir_issued_at을 돌려준다. 서명은 함수가 한다(개인 키는 함수 환경 변수에만 있다).
-- 발급은 change_log에 남기지 않는다(로그인마다 이력이 쌓이지 않게). 횟수 세기는 app.messenger_ticket_ticks에 2시간만 둔다.
-- 앱 역할은 이 표들을 읽거나 쓰지 못한다. app 스키마라 백업 대상이 아니다. 복구 뒤 비어 있으면 명부 시각을 지금 DB 시계부터
-- 다시 세므로, 메신저 서버가 마지막으로 받은 명부 시각보다 여전히 크다.

create table app.messenger_ticket_ticks (
  uid uuid not null,
  issued_at timestamptz not null default now()
);
create index messenger_ticket_ticks_uid on app.messenger_ticket_ticks (uid, issued_at);

-- 명부 시각(밀리초). 같은 밀리초에 두 번 발급해도 커지도록 마지막 값을 둔다
create table app.messenger_dir_clock (
  id boolean primary key default true check (id),
  last_ms bigint not null
);

revoke all on app.messenger_ticket_ticks, app.messenger_dir_clock from public, anon, authenticated, service_role;

create function public.app_messenger_ticket_check(p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.profiles;
  d public.profiles;
  v_now_ms bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_ms bigint;
begin
  select * into v from public.profiles where id = p_actor;
  if not found or v.status <> 'active' or v.must_change_password then
    perform app.fail('PT403', '활성 계정만 메신저에 로그인할 수 있습니다.', jsonb_build_object('reason', 'user_inactive'));
  end if;
  if v.is_ai then
    select * into d from public.profiles where id = v.delegate_of;
    if not found or d.status <> 'active' or d.must_change_password or d.is_ai or d.role not in ('admin', 'editor') then
      perform app.fail('PT403', 'AI 계정의 위임자가 유효하지 않습니다.', jsonb_build_object('reason', 'delegate_invalid'));
    end if;
  end if;

  -- 사용자별 시간당 60회. 같은 사용자의 동시 요청은 트랜잭션 권고 잠금으로 줄 세운다
  perform pg_advisory_xact_lock(hashtextextended('messenger_ticket:' || p_actor::text, 0));
  if (select count(*) from app.messenger_ticket_ticks where uid = p_actor and issued_at > now() - interval '1 hour') >= 60 then
    perform app.fail('PT429', '메신저 로그인 한도(시간당 60회)를 넘었습니다.', jsonb_build_object('reason', 'rate_limited'));
  end if;
  insert into app.messenger_ticket_ticks (uid) values (p_actor);
  delete from app.messenger_ticket_ticks where issued_at < now() - interval '2 hours';

  insert into app.messenger_dir_clock (id, last_ms) values (true, v_now_ms)
  on conflict (id) do update set last_ms = greatest(excluded.last_ms, app.messenger_dir_clock.last_ms + 1)
  returning last_ms into v_ms;

  return jsonb_build_object(
    'actor', p_actor,
    'dir_issued_at', v_ms,
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'display_name', p.display_name,
        'role', p.role,
        'status', p.status,
        'job', p.discipline,
        'is_ai', p.is_ai,
        'temp_password', p.must_change_password,
        'delegate_id', p.delegate_of,
        -- AI의 실효 역할은 위임자의 역할(관리자·편집자만 유효). 유효하지 않으면 null이고 서버가 거절한다
        'effective_role', case when p.is_ai and dl.role in ('admin', 'editor') then dl.role end,
        'chat_caps', case when p.is_ai then coalesce((
          select jsonb_agg(g.capability order by g.capability) from public.ai_grants g
          where g.ai_user = p.id and g.capability like 'chat.%' and (g.expires_at is null or g.expires_at > now())
        ), '[]'::jsonb) else '[]'::jsonb end
      ) order by p.id)
      from public.profiles p left join public.profiles dl on dl.id = p.delegate_of
    ), '[]'::jsonb)
  );
end $$;

revoke execute on function public.app_messenger_ticket_check(uuid) from public, anon, authenticated;
grant execute on function public.app_messenger_ticket_check(uuid) to service_role;

notify pgrst, 'reload schema';
