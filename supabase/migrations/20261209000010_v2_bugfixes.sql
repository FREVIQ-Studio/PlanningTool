-- 2차 버그 수정 (DESIGN 21.1). 하위 호환: 함수 본문만 바꾸거나 새 함수를 더한다.

-- ── B1. move_category: app.log의 8번째 인자(p_document_id)가 빠져 jsonb가 bigint 자리로 들어가던 오류 ──
create or replace function public.move_category(p_id bigint, p_direction text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  c public.categories;
  v_ids bigint[];
begin
  perform app.check_direction(p_direction);
  c := app.lock_category_for_write(p_id, v_actor);
  select array_agg(id order by sort_order, id) into v_ids from public.categories where build_id = c.build_id;
  v_ids := app.swap_order(v_ids, p_id, p_direction);
  if v_ids is null then
    return;
  end if;
  update public.categories s set sort_order = o.ord::int
    from unnest(v_ids) with ordinality as o(id, ord) where s.id = o.id;
  perform app.log(v_actor, 'category', p_id::text, 'move', format('카테고리 %s 순서 변경', c.name), null, c.build_id, null,
    jsonb_build_object('direction', p_direction));
end $$;

-- B2: 등록된 경로는 관리자 복구에만 사용한다.
create or replace function app.valid_attachment_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  m text[] := regexp_match(p_name, '^docs/([1-9][0-9]{0,17})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif|pdf)$');
begin
  if m is null then return false; end if;
  if exists (select 1 from public.attachments where storage_path = p_name) then
    return app.is_admin(auth.uid());
  end if;
  return exists (select 1 from public.documents where id = m[1]::bigint and deleted_at is null);
end $$;

create function public.verify_restored_attachment(p_path text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  return exists (
    select 1 from public.attachments a join storage.objects o
      on o.bucket_id = 'attachments' and o.name = a.storage_path
    where a.storage_path = p_path and o.metadata->>'size' = a.size_bytes::text
      and o.metadata->>'mimetype' = a.mime
  );
end $$;

-- 실제 객체 제거는 Storage API를 통해서만 수행한다.
create policy attachments_remove_bad_restore on storage.objects
  for delete to authenticated
  using (bucket_id = 'attachments' and (select app.my_role()) = 'admin'
    and exists (
      select 1 from public.attachments a where a.storage_path = name
        and (metadata->>'size' is distinct from a.size_bytes::text or metadata->>'mimetype' is distinct from a.mime)
    ));

-- B6: 현재 연결과 전체 연결 이력으로 옛 공유 코드의 출처를 확인한다.
create index change_log_item_document_idx on public.change_log (entity_id, document_id)
  where entity_type = 'item' and document_id is not null;

create function public.item_doc_history(p_item_id bigint)
returns table(document_id bigint, title text)
language sql stable security invoker set search_path = '' as $$
  select d.id, d.title from public.documents d
  where exists (select 1 from public.build_items i where i.id = p_item_id)
    and (exists (select 1 from public.build_items i where i.id = p_item_id and i.document_id = d.id)
      or exists (select 1 from public.change_log l where l.entity_type = 'item'
        and l.entity_id = p_item_id::text and l.document_id = d.id))
  order by d.id
$$;

-- B4: Auth 호출 전 접근을 차단하고 해당 호출이 끝날 때까지 재설정을 직렬화한다.
create table app.password_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  state text not null check (state in ('pending', 'applied', 'failed', 'done')),
  requested_by uuid references public.profiles (id) on delete set null,
  reason text not null,
  hash_before text,
  temp_hash text,
  created_at timestamptz not null default clock_timestamp(),
  applied_at timestamptz,
  done_at timestamptz
);
create unique index password_resets_active on app.password_resets (user_id) where state in ('pending', 'applied');
create index password_resets_history on app.password_resets (user_id, created_at desc);
create index password_resets_quota on app.password_resets (requested_by, created_at);
revoke all on app.password_resets from public, anon, authenticated;

create or replace function app.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = auth.uid() and p.status = 'active' and not p.must_change_password
$$;

create or replace function app.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select app.my_role() is not null
$$;

create or replace function app.actor() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform app.fail('PT401', '로그인이 필요합니다.'); end if;
  if not app.is_member() then perform app.fail('PT403', '승인 상태와 임시 비밀번호 교체 여부를 확인하세요.'); end if;
  return auth.uid();
end $$;

create or replace function app.is_admin(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles
    where id = p_uid and status = 'active' and role = 'admin' and not must_change_password)
$$;

create function app.normalize_password_resets() returns void
language sql security definer set search_path = '' as $$
  insert into app.password_resets (user_id, state, reason, hash_before, temp_hash, applied_at)
  select p.id, 'applied', '기존 임시 비밀번호 상태 복원', u.encrypted_password, u.encrypted_password, now()
  from public.profiles p join auth.users u using (id)
  where p.must_change_password and not exists (
    select 1 from app.password_resets r where r.user_id = p.id and r.state <> 'done'
  )
  on conflict do nothing
$$;
revoke execute on function app.normalize_password_resets() from public, anon, authenticated;
select app.normalize_password_resets();

create function public.admin_begin_password_reset(p_actor uuid, p_target uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_reason text := app.require_reason(p_reason);
  v_target public.profiles;
  v_id uuid;
  v_hash text;
begin
  perform pg_advisory_xact_lock(hashtextextended('password_reset:' || p_actor::text, 0));
  if not app.is_admin(p_actor) then perform app.fail('PT403', '관리자만 비밀번호를 재설정할 수 있습니다.'); end if;
  if p_target = p_actor then perform app.fail('PT422', '자기 비밀번호는 내 정보 화면에서 바꾸세요.'); end if;
  select * into v_target from public.profiles where id = p_target for update;
  if not found then perform app.fail('PT404', '사용자를 찾을 수 없습니다.'); end if;
  if v_target.status = 'pending' then perform app.fail('PT422', '먼저 사용자를 승인하세요.'); end if;
  if (select count(*) from app.password_resets where requested_by = p_actor
        and created_at >= now() - interval '24 hours') >= 20 then
    perform app.fail('PT429', '관리자 비밀번호 재설정 한도를 초과했습니다.');
  end if;
  if exists (select 1 from app.password_resets where user_id = p_target and state = 'pending'
      and created_at > now() - interval '15 minutes') then
    perform app.fail('PT409', '비밀번호 재설정이 진행 중입니다.');
  end if;
  update app.password_resets set state = 'failed', done_at = now()
    where user_id = p_target and state in ('pending', 'applied');
  select encrypted_password into v_hash from auth.users where id = p_target for share;
  update public.profiles set must_change_password = true where id = p_target;
  insert into app.password_resets (user_id, state, requested_by, reason, hash_before)
    values (p_target, 'pending', p_actor, v_reason, v_hash) returning id into v_id;
  perform app.log(p_actor, 'profile', p_target::text, 'reset_password', '임시 비밀번호 재설정 시작',
    v_reason, null, null, jsonb_build_object('stage', 'begin', 'reset_id', v_id));
  return v_id;
end $$;

create function public.admin_complete_password_reset(p_reset_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r app.password_resets;
  v_hash text;
begin
  perform 1 from public.profiles where id = (select user_id from app.password_resets where id = p_reset_id) for update;
  select * into r from app.password_resets where id = p_reset_id for update;
  if not found then perform app.fail('PT404', '재설정 요청을 찾을 수 없습니다.'); end if;
  if r.state in ('applied', 'done') then return; end if;
  if r.state <> 'pending' then perform app.fail('PT409', '종료된 재설정 요청입니다.'); end if;
  select encrypted_password into v_hash from auth.users where id = r.user_id for share;
  if v_hash is null or v_hash is not distinct from r.hash_before then
    perform app.fail('PT409', 'Auth 비밀번호 변경을 확인하지 못했습니다.');
  end if;
  update app.password_resets set state = 'applied', temp_hash = v_hash, applied_at = now() where id = p_reset_id;
  perform app.log(r.requested_by, 'profile', r.user_id::text, 'reset_password', '임시 비밀번호 발급',
    r.reason, null, null, jsonb_build_object('stage', 'applied', 'reset_id', r.id));
end $$;

create function public.admin_fail_password_reset(p_reset_id uuid, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
declare r app.password_resets;
begin
  perform 1 from public.profiles where id = (select user_id from app.password_resets where id = p_reset_id) for update;
  update app.password_resets set state = 'failed', done_at = now()
    where id = p_reset_id and state = 'pending' returning * into r;
  if found then
    perform app.log(r.requested_by, 'profile', r.user_id::text, 'reset_password', 'Auth 비밀번호 변경 실패',
      r.reason, null, null, jsonb_build_object('stage', 'failed', 'reset_id', r.id));
  end if;
end $$;

create or replace function public.admin_mark_password_reset(p_user_id uuid, p_actor uuid, p_reason text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform app.fail('PT426', '비밀번호 재설정 함수를 재배포하세요.');
  return null;
end $$;

create or replace function public.clear_must_change_password() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_flag boolean;
  v_hash text;
  r app.password_resets;
begin
  if v_uid is null then perform app.fail('PT401', '로그인이 필요합니다.'); end if;
  select must_change_password into v_flag from public.profiles where id = v_uid for update;
  if not coalesce(v_flag, false) then return; end if;
  select * into r from app.password_resets where user_id = v_uid and state <> 'done'
    order by created_at desc, case when state in ('pending', 'applied') then 0 else 1 end, id desc limit 1;
  if not found or r.state = 'pending' then
    perform app.fail('PT409', '재설정 진행 중이거나 확인할 수 없습니다. 관리자에게 문의하세요.');
  end if;
  select encrypted_password into v_hash from auth.users where id = v_uid for share;
  if v_hash is null or v_hash is not distinct from r.hash_before
    or (r.state = 'applied' and v_hash is not distinct from r.temp_hash) then
    perform app.fail('PT422', '새 비밀번호를 저장한 뒤 다시 시도하세요.');
  end if;
  update app.password_resets set state = 'done', done_at = now()
    where user_id = v_uid and state <> 'done';
  update public.profiles set must_change_password = false where id = v_uid;
  perform app.log(v_uid, 'profile', v_uid::text, 'update', '임시 비밀번호를 새 비밀번호로 변경');
end $$;

revoke execute on function public.admin_begin_password_reset(uuid, uuid, text),
  public.admin_complete_password_reset(uuid), public.admin_fail_password_reset(uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_begin_password_reset(uuid, uuid, text),
  public.admin_complete_password_reset(uuid), public.admin_fail_password_reset(uuid, text) to service_role;
revoke execute on function public.verify_restored_attachment(text), public.item_doc_history(bigint) from public, anon;
grant execute on function public.verify_restored_attachment(text), public.item_doc_history(bigint) to authenticated;

notify pgrst, 'reload schema';
