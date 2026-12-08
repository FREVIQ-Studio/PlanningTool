-- 가입·승인·역할 (DESIGN.md 5장)

create function app.hash_signup_code(p_code text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(btrim(p_code), 'UTF8')), 'hex')
$$;

-- 가입 전: 가입 코드 검사 후 메타데이터에서 코드를 지운다 (auth.users에 코드가 남지 않게)
create function app.trg_auth_user_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_hash text;
  v_code text := new.raw_user_meta_data ->> 'signup_code';
begin
  select s.signup_code_hash into v_hash from public.app_settings s where s.id;
  if v_hash is not null and (v_code is null or app.hash_signup_code(v_code) <> v_hash) then
    raise exception using errcode = 'PT403', message = '가입 코드가 올바르지 않습니다.';
  end if;
  if new.raw_user_meta_data is not null then
    new.raw_user_meta_data := new.raw_user_meta_data - 'signup_code';
  end if;
  return new;
end $$;

-- 가입 후: pending/viewer 프로필 생성 (입력 정제, 잘못된 메타데이터로 가입이 실패하지 않게)
create function app.trg_auth_user_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_name text;
  v_disc text := v_meta ->> 'discipline';
begin
  v_name := left(btrim(regexp_replace(coalesce(v_meta ->> 'display_name', ''), '\s+', ' ', 'g')), 40);
  if v_name = '' then
    v_name := left(split_part(coalesce(new.email, ''), '@', 1), 40);
  end if;
  if v_name = '' then
    v_name := '사용자';
  end if;
  if v_disc is null or v_disc not in ('planning', 'dev', 'art3d') then
    v_disc := null;
  end if;
  insert into public.profiles (id, display_name, discipline, status, role)
  values (new.id, v_name, v_disc, 'pending', 'viewer');
  return new;
end $$;

create trigger on_auth_user_before_insert
  before insert on auth.users
  for each row execute function app.trg_auth_user_before_insert();
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.trg_auth_user_after_insert();

-- ── 첫 관리자 (SQL 편집기에서 postgres로만 실행) ───────────────────
create function app.bootstrap_admin(p_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid;
begin
  perform pg_advisory_xact_lock(hashtext('admins'));
  if exists (select 1 from public.profiles where role = 'admin' and status = 'active') then
    raise exception '이미 활성 관리자가 있습니다. 관리자 지정은 앱의 사용자 관리 화면에서 하세요.';
  end if;
  select u.id into v_uid from auth.users u where lower(u.email) = lower(btrim(p_email));
  if v_uid is null then
    raise exception '이메일 %로 가입한 사용자가 없습니다. 앱에서 먼저 가입하세요.', p_email;
  end if;
  update public.profiles
    set role = 'admin', status = 'active', approved_at = now(), approved_by = null
    where id = v_uid;
  perform app.log(null, 'profile', v_uid::text, 'approve_user', '첫 관리자 지정 (bootstrap_admin)', null, null, null,
    jsonb_build_object('role', 'admin'));
  return '관리자로 지정했습니다.';
end $$;

-- ── 본인 ────────────────────────────────────────────────────
-- 상태와 관계없이 본인 프로필(승인 대기·비활성 화면 분기용)
create function public.get_my_profile()
returns table (id uuid, display_name text, role text, discipline text, status text, must_change_password boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, p.display_name, p.role, p.discipline, p.status, p.must_change_password
  from public.profiles p where p.id = auth.uid()
$$;

create function public.update_my_profile(p_display_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.actor();   -- active만 (pending·disabled 거부)
  v_name text := left(btrim(regexp_replace(coalesce(p_display_name, ''), '\s+', ' ', 'g')), 40);
  v_old text;
begin
  if v_name = '' then
    perform app.fail('PT422', '표시 이름을 입력하세요.');
  end if;
  select display_name into v_old from public.profiles where id = v_actor for update;
  if v_old = v_name then
    return;
  end if;
  update public.profiles set display_name = v_name where id = v_actor;
  perform app.log(v_actor, 'profile', v_actor::text, 'update', format('표시 이름 변경: %s → %s', v_old, v_name), null, null, null,
    jsonb_build_object('before', v_old, 'after', v_name));
end $$;

create function public.clear_must_change_password() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    perform app.fail('PT401', '로그인이 필요합니다.');
  end if;
  update public.profiles set must_change_password = false where id = v_uid and must_change_password;
  if found then
    perform app.log(v_uid, 'profile', v_uid::text, 'update', '임시 비밀번호를 새 비밀번호로 변경');
  end if;
end $$;

-- ── 관리자 ──────────────────────────────────────────────────
create function public.list_users_admin()
returns table (
  id uuid, email text, display_name text, role text, discipline text, status text,
  must_change_password boolean, created_at timestamptz, approved_at timestamptz, email_confirmed_at timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  return query
    select p.id, u.email::text, p.display_name, p.role, p.discipline, p.status, p.must_change_password,
           p.created_at, p.approved_at, u.email_confirmed_at
    from public.profiles p join auth.users u on u.id = p.id
    order by (p.status = 'pending') desc, p.created_at;
end $$;

create function app.check_role_value(p_role text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_role is null or p_role not in ('admin', 'editor', 'viewer') then
    raise exception using errcode = 'PT422', message = '역할은 admin, editor, viewer 중 하나여야 합니다.';
  end if;
end $$;

create function app.check_discipline_value(p_discipline text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_discipline is not null and p_discipline not in ('planning', 'dev', 'art3d') then
    raise exception using errcode = 'PT422', message = '직군은 planning, dev, art3d 중 하나여야 합니다.';
  end if;
end $$;

create function app.active_admin_count() returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.profiles where role = 'admin' and status = 'active'
$$;

create function public.approve_user(p_user_id uuid, p_role text, p_discipline text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_p public.profiles;
  v_require_confirmed boolean;
begin
  perform app.check_role_value(p_role);
  perform app.check_discipline_value(p_discipline);
  perform pg_advisory_xact_lock(hashtext('admins'));
  select * into v_p from public.profiles where id = p_user_id for update;
  if not found then
    perform app.fail('PT404', '사용자를 찾을 수 없습니다.');
  end if;
  if v_p.status <> 'pending' then
    perform app.fail('PT422', '승인 대기 중인 사용자만 승인할 수 있습니다. 역할 변경은 역할 변경 기능을 쓰세요.');
  end if;
  select s.require_email_confirmed into v_require_confirmed from public.app_settings s where s.id;
  if v_require_confirmed and not exists (
       select 1 from auth.users u where u.id = p_user_id and u.email_confirmed_at is not null) then
    perform app.fail('PT422', '이메일 인증을 마치지 않은 사용자입니다.');
  end if;
  update public.profiles
    set status = 'active', role = p_role, discipline = coalesce(p_discipline, discipline),
        approved_at = now(), approved_by = v_actor
    where id = p_user_id;
  perform app.log(v_actor, 'profile', p_user_id::text, 'approve_user',
    format('%s 승인 (%s)', v_p.display_name, p_role), null, null, null,
    jsonb_build_object('role', p_role, 'discipline', coalesce(p_discipline, v_p.discipline)));
end $$;

create function public.set_user_role(p_user_id uuid, p_role text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_reason text := app.require_reason(p_reason);
  v_p public.profiles;
begin
  perform app.check_role_value(p_role);
  if p_user_id = v_actor then
    perform app.fail('PT422', '자기 자신의 역할은 바꿀 수 없습니다.');
  end if;
  perform pg_advisory_xact_lock(hashtext('admins'));
  select * into v_p from public.profiles where id = p_user_id for update;
  if not found then
    perform app.fail('PT404', '사용자를 찾을 수 없습니다.');
  end if;
  if v_p.status = 'pending' then
    perform app.fail('PT422', '승인 대기 중인 사용자는 먼저 승인하세요.');
  end if;
  if v_p.role = p_role then
    return;
  end if;
  if v_p.role = 'admin' and v_p.status = 'active' and app.active_admin_count() <= 1 then
    perform app.fail('PT422', '마지막 관리자는 강등할 수 없습니다.');
  end if;
  update public.profiles set role = p_role where id = p_user_id;
  perform app.log(v_actor, 'profile', p_user_id::text, 'set_role',
    format('%s 역할 변경: %s → %s', v_p.display_name, v_p.role, p_role), v_reason, null, null,
    jsonb_build_object('before', v_p.role, 'after', p_role));
end $$;

create function public.set_user_status(p_user_id uuid, p_status text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_reason text := app.require_reason(p_reason);
  v_p public.profiles;
begin
  if p_status is null or p_status not in ('active', 'disabled') then
    perform app.fail('PT422', '상태는 active 또는 disabled여야 합니다.');
  end if;
  if p_user_id = v_actor then
    perform app.fail('PT422', '자기 자신의 상태는 바꿀 수 없습니다.');
  end if;
  perform pg_advisory_xact_lock(hashtext('admins'));
  select * into v_p from public.profiles where id = p_user_id for update;
  if not found then
    perform app.fail('PT404', '사용자를 찾을 수 없습니다.');
  end if;
  if v_p.status = p_status then
    return;
  end if;
  if v_p.status = 'pending' and p_status = 'active' then
    perform app.fail('PT422', '승인 대기 중인 사용자는 승인 기능으로 활성화하세요.');
  end if;
  if v_p.role = 'admin' and v_p.status = 'active' and app.active_admin_count() <= 1 then
    perform app.fail('PT422', '마지막 관리자는 비활성화할 수 없습니다.');
  end if;
  update public.profiles set status = p_status where id = p_user_id;
  perform app.log(v_actor, 'profile', p_user_id::text, 'set_status',
    format('%s 상태 변경: %s → %s', v_p.display_name, v_p.status, p_status), v_reason, null, null,
    jsonb_build_object('before', v_p.status, 'after', p_status));
end $$;

create function public.set_signup_code(p_code text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
begin
  if p_code is not null and char_length(btrim(p_code)) between 1 and 5 then
    perform app.fail('PT422', '가입 코드는 6자 이상으로 정하세요.');
  end if;
  update public.app_settings
    set signup_code_hash = case when p_code is null or btrim(p_code) = '' then null else app.hash_signup_code(p_code) end
    where id;
  perform app.log(v_actor, 'settings', 'signup_code', 'update',
    case when p_code is null or btrim(p_code) = '' then '가입 코드 해제' else '가입 코드 변경' end);
end $$;

-- Edge Function admin-reset-password 전용 (service_role만 실행). 비밀번호 자체는 기록하지 않는다.
create function public.admin_mark_password_reset(p_user_id uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
begin
  if not app.is_admin(p_actor) then
    perform app.fail('PT403', '관리자만 비밀번호를 재설정할 수 있습니다.');
  end if;
  if p_user_id = p_actor then
    perform app.fail('PT422', '자기 비밀번호는 내 정보 화면에서 바꾸세요.');
  end if;
  update public.profiles set must_change_password = true where id = p_user_id returning display_name into v_name;
  if v_name is null then
    perform app.fail('PT404', '사용자를 찾을 수 없습니다.');
  end if;
  perform app.log(p_actor, 'profile', p_user_id::text, 'reset_password', format('%s 비밀번호 재설정', v_name));
end $$;

create function public.get_admin_badges() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  return jsonb_build_object(
    'pending_users', (select count(*) from public.profiles where status = 'pending'),
    'last_backup_at', (select m.last_backup_at from public.app_meta m where m.id),
    'signup_code_set', (select s.signup_code_hash is not null from public.app_settings s where s.id)
  );
end $$;

create function public.get_usage_admin() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  return jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'db_limit_bytes', 500 * 1024 * 1024,
    'attachment_bytes', (select coalesce(sum(size_bytes), 0) from public.attachments),
    'storage_limit_bytes', 1024 * 1024 * 1024,
    'documents', (select count(*) from public.documents where deleted_at is null),
    'revisions', (select count(*) from public.doc_revisions),
    'attachments', (select count(*) from public.attachments)
  );
end $$;

create function public.update_app_meta(
  p_workspace_name text, p_min_app_version text, p_latest_app_version text, p_download_note text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_before jsonb;
begin
  select to_jsonb(m) - 'last_backup_at' - 'updated_at' into v_before from public.app_meta m where m.id;
  update public.app_meta
    set workspace_name = btrim(p_workspace_name),
        min_app_version = p_min_app_version,
        latest_app_version = nullif(btrim(coalesce(p_latest_app_version, '')), ''),
        download_note = coalesce(p_download_note, ''),
        updated_at = now()
    where id;
  perform app.log(v_actor, 'settings', 'app_meta', 'update', '앱 설정 변경', null, null, null,
    jsonb_build_object('before', v_before, 'after', jsonb_build_object(
      'workspace_name', p_workspace_name, 'min_app_version', p_min_app_version,
      'latest_app_version', p_latest_app_version, 'download_note', p_download_note)));
end $$;

create function public.record_backup() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.actor();
  update public.app_meta set last_backup_at = now() where id;
end $$;

-- 접속 확인·정지 방지 (데이터 없음, anon 허용)
create function public.ping() returns timestamptz
language sql stable set search_path = '' as $$ select now() $$;
