-- 비밀번호 재설정에도 사유를 받는다 (DESIGN 6.5 "사유 필수" 목록). Edge Function admin-reset-password가 호출한다.
-- 대상이 활성·비활성 회원일 때만 허용한다 (승인 대기자는 승인부터).
drop function public.admin_mark_password_reset(uuid, uuid);

create function public.admin_mark_password_reset(p_user_id uuid, p_actor uuid, p_reason text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_reason text := app.require_reason(p_reason);
  v_name text;
  v_status text;
begin
  if not app.is_admin(p_actor) then
    perform app.fail('PT403', '관리자만 비밀번호를 재설정할 수 있습니다.');
  end if;
  if p_user_id = p_actor then
    perform app.fail('PT422', '자기 비밀번호는 내 정보 화면에서 바꾸세요.');
  end if;
  select display_name, status into v_name, v_status from public.profiles where id = p_user_id for update;
  if v_name is null then
    perform app.fail('PT404', '사용자를 찾을 수 없습니다.');
  end if;
  if v_status = 'pending' then
    perform app.fail('PT422', '승인 대기 중인 사용자입니다. 먼저 승인하세요.');
  end if;
  update public.profiles set must_change_password = true where id = p_user_id;
  perform app.log(p_actor, 'profile', p_user_id::text, 'reset_password', format('%s 비밀번호 재설정', v_name), v_reason);
  return v_name;
end $$;

revoke execute on function public.admin_mark_password_reset(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_mark_password_reset(uuid, uuid, text) to service_role;
