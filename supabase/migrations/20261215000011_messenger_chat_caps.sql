-- 메신저 AI 능력 chat.write · chat.manage · chat.admin (docs/design/messenger-design.md 10.3, 17.2 M-1)
--
-- - 능력 목록에 셋을 더한다. 새 AI 계정과 기존 AI 계정에는 chat.write만 준다.
--   chat.manage(채널 만들기·수정·보관, 초대·내보내기)와 chat.admin(타인 메시지 삭제, 세션 폐기, 설정)은 사람 관리자가 따로 준다.
-- - chat.admin은 위임자가 admin인 AI에게만 준다. 위임자가 바뀌어 admin이 아니게 되면 메신저 서버가 명부의 실효 역할로 거절한다.
-- - set_ai_grants_admin의 preset all은 "자동 부여 목록"(chat.manage·chat.admin 제외)을 뜻한다. 이전에는 목록 전부였고,
--   그때 목록에는 chat.*가 없었으므로 기존 호출자가 받는 능력은 chat.write가 더해지는 것 말고 같다.
-- - 앱·CLI가 능력 목록을 서버에서 읽는 list_ai_capabilities()를 더한다(이름표만 클라이언트에 둔다).
-- 서명·호출 의미 유지: 바꾸는 함수는 같은 시그니처로 다시 만든다. 오버로드 없음.

create or replace function app.ai_capabilities() returns text[]
language sql immutable set search_path = '' as $$
  select array['doc.write', 'doc.canvas', 'doc.publish', 'doc.delete', 'lease', 'comment', 'issue.write',
    'issue.delete', 'attachment', 'calendar', 'review', 'ack', 'notify', 'build.write', 'build.bulk',
    'build.close', 'admin.users', 'admin.settings', 'admin.ops', 'profile',
    'chat.write', 'chat.manage', 'chat.admin']
$$;

-- 사람 관리자가 명시적으로 주어야 하는 능력
create function app.ai_explicit_capabilities() returns text[]
language sql immutable set search_path = '' as $$
  select array['chat.manage', 'chat.admin']
$$;

-- 새 AI 계정에 자동으로 주는 능력(= preset all)
create function app.ai_default_capabilities() returns text[]
language sql immutable set search_path = '' as $$
  select array(select c from unnest(app.ai_capabilities()) with ordinality as t(c, n)
    where c <> all (app.ai_explicit_capabilities()) order by n)
$$;

-- 기존 AI 계정 백필: chat.write만
insert into public.ai_grants (ai_user, capability, reason)
select p.id, 'chat.write', '메신저 기본 부여' from public.profiles p
where p.is_ai
on conflict do nothing;

create or replace function app.trg_ai_default_grants() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_ai and (tg_op = 'INSERT' or old.is_ai is distinct from new.is_ai
      or (old.approved_at is null and new.approved_at is not null)) then
    insert into public.ai_grants (ai_user, capability, granted_by, reason)
    select new.id, c, new.approved_by, '기본 부여' from unnest(app.ai_default_capabilities()) c
    on conflict do nothing;
  end if;
  return new;
end $$;

create or replace function public.set_ai_grants_admin(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_target uuid := (p->>'user_id')::uuid;
  v_reason text := app.require_reason(p->>'reason');
  v_preset text := p->>'preset';
  v_add text[] := coalesce(array(select jsonb_array_elements_text(coalesce(p->'grant', '[]'::jsonb))), '{}');
  v_remove text[] := coalesce(array(select jsonb_array_elements_text(coalesce(p->'revoke', '[]'::jsonb))), '{}');
  v_expires timestamptz := (p->>'expires_at')::timestamptz;
  v_bad text;
  v_delegate_role text;
begin
  if exists (select 1 from app.principal() where is_ai) then perform app.fail('PT403', '사람 관리자만 AI 능력을 바꿀 수 있습니다.'); end if;
  perform 1 from public.profiles where id = v_target and is_ai for update;
  if not found then perform app.fail('PT404', 'AI 계정을 찾을 수 없습니다.'); end if;
  if v_preset is not null and v_preset not in ('all', 'none') then perform app.fail('PT422', 'preset은 all 또는 none입니다.'); end if;
  select x into v_bad from unnest(v_add || v_remove) x where x <> all (app.ai_capabilities()) limit 1;
  if v_bad is not null then perform app.fail('PT422', format('알 수 없는 능력: %s', v_bad)); end if;
  if 'chat.admin' = any (v_add) then
    select d.role into v_delegate_role from public.profiles a join public.profiles d on d.id = a.delegate_of where a.id = v_target;
    if v_delegate_role is distinct from 'admin' then
      perform app.fail('PT422', 'chat.admin은 위임자가 관리자인 AI 계정에만 줄 수 있습니다.');
    end if;
  end if;
  if v_preset = 'none' then delete from public.ai_grants where ai_user = v_target; end if;
  -- all = 자동 부여 목록. 명시 능력(chat.manage·chat.admin)은 --grant로 따로 준다
  if v_preset = 'all' then v_add := array(select distinct x from unnest(app.ai_default_capabilities() || v_add) x); end if;
  delete from public.ai_grants where ai_user = v_target and capability = any (v_remove);
  insert into public.ai_grants (ai_user, capability, granted_by, reason, expires_at)
    select v_target, c, v_actor, v_reason, v_expires from unnest(v_add) c
    on conflict (ai_user, capability) do update set granted_by = excluded.granted_by, reason = excluded.reason,
      expires_at = excluded.expires_at, granted_at = now();
  perform app.log(v_actor, 'profile', v_target::text, 'set_ai_grants', 'AI 능력 변경', v_reason, null, null,
    jsonb_build_object('preset', v_preset, 'grant', to_jsonb(v_add), 'revoke', to_jsonb(v_remove), 'expires_at', v_expires));
  return jsonb_build_object('user_id', v_target, 'capabilities',
    coalesce((select jsonb_agg(capability order by capability) from public.ai_grants where ai_user = v_target), '[]'::jsonb));
end $$;

-- 능력 목록(이름표는 클라이언트). 구성원 누구나 읽는다.
create function public.list_ai_capabilities() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from app.principal()) then perform app.fail('PT403', '활성 사용자만 조회할 수 있습니다.'); end if;
  return jsonb_build_object(
    'capabilities', to_jsonb(app.ai_capabilities()),
    'defaults', to_jsonb(app.ai_default_capabilities()),
    'explicit', to_jsonb(app.ai_explicit_capabilities()),
    'admin_delegate_only', jsonb_build_array('chat.admin'));
end $$;

revoke execute on function app.ai_explicit_capabilities(), app.ai_default_capabilities() from public, anon, authenticated;
revoke execute on function public.list_ai_capabilities() from public, anon;
grant execute on function public.list_ai_capabilities() to authenticated;

notify pgrst, 'reload schema';
