-- DESIGN-v2 9.4: 공통 권한, 문서 저장 계약, 레인 훅.
alter table public.profiles
  drop constraint profiles_role_check,
  add column delegate_of uuid references public.profiles(id),
  add column is_ai boolean not null default false,
  add constraint profiles_role_check check (role in ('admin', 'editor', 'viewer', 'ai_drafter')),
  add constraint profiles_ai_kind check ((role = 'ai_drafter') = is_ai and is_ai = (delegate_of is not null));

create function app.check_ai_profile() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.is_ai is distinct from old.is_ai and (old.approved_at is not null or old.status <> 'pending') then
    perform app.fail('PT403', '승인 후 계정 종류를 바꿀 수 없습니다.');
  end if;
  if new.is_ai and (tg_op = 'INSERT' or new.is_ai is distinct from old.is_ai
    or new.delegate_of is distinct from old.delegate_of) then
    if new.delegate_of = new.id or not exists (
      select 1 from public.profiles where id = new.delegate_of and not is_ai
        and status = 'active' and not must_change_password and role in ('admin', 'editor')
    ) then
      perform app.fail('PT422', '활성 관리자 또는 편집자를 위임자로 지정하세요.');
    end if;
  end if;
  return new;
end $$;

create trigger profiles_ai_guard before insert or update on public.profiles
for each row execute function app.check_ai_profile();

create function app.principal() returns table(uid uuid, role text, is_ai boolean, delegate uuid)
language sql stable security definer set search_path = '' as $$
  select p.id, p.role, p.is_ai, p.delegate_of
  from public.profiles p left join public.profiles d on d.id = p.delegate_of
  where p.id = auth.uid() and p.status = 'active' and not p.must_change_password
    and (not p.is_ai or (d.status = 'active' and not d.must_change_password and not d.is_ai
      and d.role in ('admin', 'editor')))
$$;

create or replace function app.my_role() returns text
language sql stable security definer set search_path = '' as $$ select role from app.principal() $$;

create or replace function app.is_member() returns boolean
language sql stable security definer set search_path = '' as $$ select exists(select 1 from app.principal()) $$;

create or replace function app.is_admin(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.profiles where id = p_uid
    and status = 'active' and not must_change_password and not is_ai and role = 'admin')
$$;

create or replace function app.require_role(p_min text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := app.actor();
begin
  if app.my_role() = 'ai_drafter' or app.role_rank(app.my_role()) < app.role_rank(p_min) then
    perform app.fail('PT403', '이 작업을 할 권한이 없습니다.');
  end if;
  return v_uid;
end $$;

create function app.require_human() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := app.actor();
begin
  if app.my_role() = 'ai_drafter' then perform app.fail('PT403', '사람 계정에서만 사용할 수 있습니다.'); end if;
  return v_uid;
end $$;

create function app.require_writer() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := app.actor();
begin
  if app.my_role() not in ('admin', 'editor', 'ai_drafter') then
    perform app.fail('PT403', '기획서 편집 권한이 없습니다.');
  end if;
  return v_uid;
end $$;

create function app.lock_ai_delegation(p_uid uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare p public.profiles;
begin
  select * into p from public.profiles where id = p_uid for share;
  if p.is_ai then
    perform 1 from public.profiles where id = p.delegate_of for share;
    if not app.is_member() then
      perform app.fail('PT403', 'AI 위임자의 쓰기 권한이 만료되었습니다.');
    end if;
  end if;
  return p.delegate_of;
end $$;

create function app.can_read_own_profile() returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_member() or exists(select 1 from public.profiles where id = auth.uid() and not is_ai)
$$;
grant execute on function app.can_read_own_profile() to authenticated;
alter policy profiles_self on public.profiles
  using (id = (select auth.uid()) and (select app.can_read_own_profile()));

create or replace function public.update_my_profile(p_display_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_name text := left(btrim(regexp_replace(coalesce(p_display_name, ''), '\s+', ' ', 'g')), 40);
  v_old text;
begin
  if app.refresh_usage() = 'danger' and not app.is_admin(v_actor) then
    perform app.fail('PT507', '공간 부족으로 관리자만 변경할 수 있습니다.');
  end if;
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

create or replace function public.set_user_role(p_user_id uuid, p_role text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_reason text := app.require_reason(p_reason);
  v_p public.profiles;
begin
  if p_user_id = v_actor then
    perform app.fail('PT422', '자기 자신의 역할은 바꿀 수 없습니다.');
  end if;
  perform pg_advisory_xact_lock(hashtext('admins'));
  select * into v_p from public.profiles where id = p_user_id for update;
  if not found then
    perform app.fail('PT404', '사용자를 찾을 수 없습니다.');
  end if;
  if v_p.is_ai <> (p_role = 'ai_drafter') then
    perform app.fail('PT403', '계정 종류를 바꿀 수 없습니다.');
  end if;
  if v_p.is_ai then return; end if;
  perform app.check_role_value(p_role);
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

create function public.approve_user_v2(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_target uuid := (p->>'user_id')::uuid;
  v_delegate uuid := (p->>'delegate_of')::uuid;
  v_role text := p->>'role';
  v_discipline text := p->>'discipline';
  v_profile public.profiles;
begin
  if v_role is distinct from 'ai_drafter' then
    if v_delegate is not null then perform app.fail('PT422', '사람 계정에는 위임자를 지정할 수 없습니다.'); end if;
    perform public.approve_user(v_target, v_role, v_discipline);
    return;
  end if;
  perform app.check_discipline_value(v_discipline);
  perform pg_advisory_xact_lock(hashtext('admins'));
  select * into v_profile from public.profiles where id = v_target for update;
  if not found then perform app.fail('PT404', '사용자를 찾을 수 없습니다.'); end if;
  if v_profile.status <> 'pending' then perform app.fail('PT422', '승인 대기 중인 사용자만 승인할 수 있습니다.'); end if;
  if (select require_email_confirmed from public.app_settings where id) and not exists (
    select 1 from auth.users where id = v_target and email_confirmed_at is not null
  ) then
    perform app.fail('PT422', '이메일 인증을 마치지 않은 사용자입니다.');
  end if;
  update public.profiles set status = 'active', role = v_role, is_ai = true, delegate_of = v_delegate,
    discipline = coalesce(v_discipline, discipline), approved_at = now(), approved_by = v_actor where id = v_target;
  perform app.log(v_actor, 'profile', v_target::text, 'approve_user', 'AI 계정 승인', null, null, null,
    jsonb_build_object('role', v_role, 'delegator', v_delegate));
end $$;

create function public.set_ai_delegate(p_ai_user uuid, p_delegate uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_reason text := app.require_reason(p_reason);
  v_before uuid;
begin
  perform pg_advisory_xact_lock(hashtext('admins'));
  select delegate_of into v_before from public.profiles where id = p_ai_user and is_ai for update;
  if not found then perform app.fail('PT404', 'AI 계정을 찾을 수 없습니다.'); end if;
  if v_before is not distinct from p_delegate then return; end if;
  update public.profiles set delegate_of = p_delegate where id = p_ai_user;
  perform app.log(v_actor, 'profile', p_ai_user::text, 'set_delegate', 'AI 위임자 변경', v_reason, null, null,
    jsonb_build_object('before', v_before, 'after', p_delegate));
end $$;

alter table public.app_meta
  add column features jsonb not null default '{"canvas":false}'::jsonb check (jsonb_typeof(features) = 'object'),
  add column last_db_only_backup_at timestamptz;
alter table public.documents
  add column kind text not null default 'markdown' check (kind in ('markdown', 'canvas')),
  add column create_request_id uuid,
  add column create_request_hash text;
alter table public.doc_revisions
  add column ai_delegator uuid references public.profiles(id),
  add column request_id uuid,
  add column search_text text;
alter table public.attachments add column purging_at timestamptz;
create unique index documents_request on public.documents (created_by, create_request_id) where create_request_id is not null;
create unique index revisions_request on public.doc_revisions (created_by, request_id) where request_id is not null;
create index change_log_actor_at on public.change_log (actor_id, at);
create index change_log_audience on public.change_log using gin ((data->'audience'));
alter table public.change_log drop constraint change_log_entity_type_check,
  add constraint change_log_entity_type_check check (entity_type in (
    'build', 'category', 'item', 'document', 'revision', 'attachment', 'profile', 'settings', 'comment', 'issue', 'lease'
  ));
alter table public.change_log add constraint change_log_action_check check (action in (
  'create','update','delete','restore','move','save_revision','publish','status','complete','reopen',
  'assign_build','unassign_build','assign_doc','unassign_doc','repin','carry_over',
  'approve_user','set_role','set_status','reset_password',
  'comment','comment_resolve','comment_delete','ack','purge_orphans','reorder','set_delegate','feature_toggle',
  'issue_create','issue_update','issue_move','issue_build','issue_delete','issue_link_spec','issue_unlink_spec',
  'issue_repin_spec','issue_reassign','lease_take_over'
));

create function public.record_backup_v2(p_kind text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_human();
  if p_kind = 'full' then
    update public.app_meta set last_backup_at = now() where id;
  elsif p_kind = 'db_only' then
    update public.app_meta set last_db_only_backup_at = now() where id;
  else
    perform app.fail('PT422', '백업 종류가 올바르지 않습니다.');
  end if;
end $$;

create or replace function public.record_backup() returns void
language sql security definer set search_path = '' as $$ select public.record_backup_v2('full') $$;

create function public.update_app_meta_v2(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_before jsonb;
  v_features jsonb := p->'features';
  m public.app_meta;
begin
  select * into m from public.app_meta where id for update;
  perform public.update_app_meta(
    coalesce(p->>'workspace_name', m.workspace_name), coalesce(p->>'min_app_version', m.min_app_version),
    case when p ? 'latest_app_version' then p->>'latest_app_version' else m.latest_app_version end,
    coalesce(p->>'download_note', m.download_note));
  if v_features is null then return; end if;
  if jsonb_typeof(v_features) <> 'object' or exists (select 1 from jsonb_each(v_features) where jsonb_typeof(value) <> 'boolean') then
    perform app.fail('PT422', '기능 설정은 불리언 값이어야 합니다.');
  end if;
  v_before := m.features;
  v_features := v_before || v_features;
  if v_before is distinct from v_features then
    update public.app_meta set features = v_features where id;
    perform app.log(v_actor, 'settings', 'features', 'feature_toggle', '기능 설정 변경', null, null, null,
      jsonb_build_object('before', v_before, 'after', v_features));
  end if;
end $$;

create table app.db_size_cache (
  id integer primary key check (id = 1),
  bytes bigint not null,
  measured_at timestamptz not null
);
create table app.storage_usage_cache (
  id integer primary key check (id = 1),
  bytes bigint not null,
  measured_at timestamptz not null
);
revoke all on app.db_size_cache, app.storage_usage_cache from public, anon, authenticated;
insert into app.db_size_cache values (1, pg_database_size(current_database()), now());
insert into app.storage_usage_cache values (1, (select coalesce(sum(size_bytes), 0) from public.attachments), now());

create function app.read_usage_level() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when not app.is_member() then 'ok'
    when d.bytes >= 460 * 1048576 or s.bytes >= 950 * 1048576 then 'danger'
    when d.bytes >= 400 * 1048576 or s.bytes >= 850 * 1048576 then 'limit'
    when d.bytes >= 300 * 1048576 or s.bytes >= 700 * 1048576 then 'notice'
    else 'ok' end
  from app.db_size_cache d cross join app.storage_usage_cache s
$$;
grant execute on function app.read_usage_level() to authenticated;

create function app.refresh_usage() returns text
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from app.db_size_cache where measured_at <= clock_timestamp() - interval '10 minutes')
     and pg_try_advisory_xact_lock(hashtext('usage_measure')) then
    update app.db_size_cache set bytes = pg_database_size(current_database()), measured_at = clock_timestamp()
      where measured_at <= clock_timestamp() - interval '10 minutes';
  end if;
  return app.read_usage_level();
end $$;

create or replace function app.log(
  p_actor uuid, p_entity_type text, p_entity_id text, p_action text, p_summary text,
  p_reason text default null, p_build_id bigint default null, p_document_id bigint default null,
  p_data jsonb default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_action <> 'reset_password' and p_entity_type <> 'profile' and not app.is_admin(p_actor) and app.refresh_usage() = 'danger' then
    perform app.fail('PT507', '저장 공간이 부족합니다. 관리자에게 정리 또는 백업을 요청하세요.');
  end if;
  insert into public.change_log (actor_id, entity_type, entity_id, action, summary, reason, build_id, document_id, data)
  values (p_actor, p_entity_type, p_entity_id, p_action, p_summary, nullif(btrim(p_reason), ''), p_build_id, p_document_id, p_data);
end $$;

create function app.validate_content(p_kind text, p_content text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_kind is distinct from 'markdown' then perform app.fail('PT422', '현재 앱은 마크다운만 저장할 수 있습니다.'); end if;
  if p_content is null or octet_length(p_content) > 1048576 then
    perform app.fail('PT422', '본문은 1MiB 이하로 작성하세요.');
  end if;
end $$;

create function app.attachment_refs(p_kind text, p_content text) returns uuid[]
language sql immutable set search_path = '' as $$
  select case when p_kind = 'markdown' then app.attachment_refs(p_content) else '{}'::uuid[] end
$$;
create function app.extract_search_text(p_kind text, p_content text) returns text
language sql immutable set search_path = '' as $$ select null::text $$;
create function app.after_revision_saved(p_revision_id bigint) returns void
language plpgsql set search_path = '' as $$ begin end $$;
create function app.check_publish(p_revision_id bigint) returns void
language plpgsql set search_path = '' as $$ begin end $$;
create function app.audience_extra(p_entity_type text, p_entity_id bigint) returns uuid[]
language sql stable set search_path = '' as $$ select '{}'::uuid[] $$;
create function app.check_build_close(p_build_id bigint) returns void
language plpgsql set search_path = '' as $$ begin end $$;
create function app.check_build_delete(p_build_id bigint) returns void
language plpgsql set search_path = '' as $$ begin end $$;
create function app.on_items_carried(p_pairs jsonb) returns void
language plpgsql set search_path = '' as $$ begin end $$;
create function app.on_item_deleting(p_item_id bigint) returns void
language plpgsql set search_path = '' as $$ begin end $$;

create or replace function app.trg_doc_revisions_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = 'PT422', message = '기획서 리비전은 삭제할 수 없습니다.';
  end if;
  if new.id is distinct from old.id
     or new.document_id is distinct from old.document_id
     or new.rev_no is distinct from old.rev_no
     or new.title is distinct from old.title
     or new.content is distinct from old.content
     or new.change_note is distinct from old.change_note
     or new.created_at is distinct from old.created_at
     or new.created_by is distinct from old.created_by
     or new.ai_delegator is distinct from old.ai_delegator
     or new.request_id is distinct from old.request_id
     or new.search_text is distinct from old.search_text then
    raise exception using errcode = 'PT422', message = '기획서 리비전 내용은 바꿀 수 없습니다.';
  end if;
  if old.version_no is not null then
    raise exception using errcode = 'PT422', message = '확정된 리비전은 바꿀 수 없습니다.';
  end if;
  return new;
end $$;

create function app.check_ai_quota(p_uid uuid, p_content text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_hour int; v_day int; v_bytes bigint;
begin
  if app.refresh_usage() in ('limit', 'danger') then perform app.fail('PT507', '저장 공간 제한으로 AI 초안을 저장할 수 없습니다.'); end if;
  if octet_length(p_content) > 262144 then perform app.fail('PT422', 'AI 초안 본문은 256KiB 이하여야 합니다.'); end if;
  select count(*) filter (where at >= now() - interval '1 hour'), count(*), coalesce(sum((data->>'bytes')::bigint),0)
    into v_hour, v_day, v_bytes
    from public.change_log where actor_id = p_uid and at >= now() - interval '24 hours'
      and action in ('create', 'save_revision') and data->>'by_ai' = 'true';
  if v_hour >= 30 or v_day >= 60 or v_bytes + octet_length(p_content) > 10485760 then
    perform app.fail('PT429', 'AI 저장 한도를 초과했습니다.');
  end if;
end $$;

create function app.check_document_kind(p_kind text, p_v2 boolean, p_ai boolean, p_creating boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'markdown' then return; end if;
  if not p_v2 then perform app.fail('PT426', '앱을 업데이트하세요.'); end if;
  if p_ai then perform app.fail('PT403', 'AI 계정은 마크다운만 저장할 수 있습니다.'); end if;
  if p_kind = 'canvas' and not coalesce((select (features->>'canvas')::boolean from public.app_meta where id),false) then
    perform app.fail('PT422', '캔버스 기능이 꺼져 있습니다.');
  end if;
  if p_kind = 'canvas' and (app.refresh_usage() in ('limit','danger')
      or (p_creating and (select count(*) from public.documents where kind = 'canvas' and deleted_at is null) >= 100)) then
    perform app.fail('PT507', '캔버스 저장 한도에 도달했습니다.');
  end if;
end $$;

create function app.create_document_core(p jsonb, p_v2 boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := case when p_v2 then app.require_writer() else app.require_role('editor') end;
  v_kind text := coalesce(p->>'kind', 'markdown');
  v_parent bigint := (p->>'parent_id')::bigint;
  v_discipline text := p->>'discipline';
  v_title text := app.clean_title(p->>'title');
  v_content text := coalesce(p->>'content', '');
  v_note text := p->>'reason';
  v_request uuid := (p->>'request_id')::uuid;
  v_delegate uuid := app.lock_ai_delegation(v_actor);
  v_hash text;
  v_previous public.documents;
  v_doc bigint;
  v_rev bigint;
  v_sort int;
begin
  if v_request is not null or v_delegate is not null then
    perform pg_advisory_xact_lock(hashtext('ai_quota:' || v_actor::text));
  end if;
  if v_request is not null then
    v_hash := encode(sha256(convert_to(jsonb_build_array(v_kind, v_parent, v_discipline, v_title, v_content, v_note)::text, 'UTF8')), 'hex');
    select * into v_previous from public.documents where created_by = v_actor and create_request_id = v_request;
    if found then
      if v_hash is distinct from v_previous.create_request_hash then perform app.fail('PT409', '요청 ID에 다른 내용이 저장돼 있습니다.'); end if;
      return jsonb_build_object('id', v_previous.id, 'rev_no', 1, 'duplicate', true);
    end if;
  end if;
  if v_delegate is not null then
    if length(btrim(coalesce(v_note, ''))) < 2 then perform app.fail('PT422', 'AI 저장 사유는 2자 이상 적으세요.'); end if;
    v_note := app.require_reason(v_note);
    perform app.check_ai_quota(v_actor, v_content);
  end if;
  perform app.check_document_kind(v_kind, p_v2, v_delegate is not null, true);
  perform app.validate_content(v_kind, v_content);
  perform app.check_doc_discipline(v_discipline);
  if v_parent is not null and not exists (select 1 from public.documents where id = v_parent and deleted_at is null) then
    perform app.fail('PT404', '상위 기획서를 찾을 수 없습니다.');
  end if;
  if cardinality(app.attachment_refs(v_kind, v_content)) > 0 then
    perform app.fail('PT422', '새 기획서는 첨부를 참조할 수 없습니다. 먼저 저장한 뒤 이미지를 올리세요.');
  end if;
  select coalesce(max(sort_order),0) + 1 into v_sort from public.documents where parent_id is not distinct from v_parent;
  insert into public.documents (parent_id, sort_order, discipline, title, head_rev_no, created_by, updated_by, kind, create_request_id, create_request_hash)
    values (v_parent, v_sort, v_discipline, v_title, 1, v_actor, v_actor, v_kind, v_request, v_hash) returning id into v_doc;
  insert into public.doc_revisions (document_id, rev_no, title, content, change_note, created_by, ai_delegator, search_text)
    values (v_doc, 1, v_title, v_content, v_note, v_actor, v_delegate, app.extract_search_text(v_kind, v_content)) returning id into v_rev;
  update public.documents set head_rev_id = v_rev where id = v_doc;
  perform app.after_revision_saved(v_rev);
  perform app.log(v_actor, 'document', v_doc::text, 'create', format('기획서 생성: %s', v_title), v_note, null, v_doc,
    jsonb_build_object('rev_no', 1, 'title', v_title, 'bytes', octet_length(v_content))
    || case when v_delegate is null then '{}'::jsonb else jsonb_build_object('by_ai', true, 'delegator', v_delegate, 'request_id', v_request) end);
  return jsonb_build_object('id', v_doc, 'rev_no', 1, 'duplicate', false);
end $$;

create function app.save_document_core(p jsonb, p_v2 boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := case when p_v2 then app.require_writer() else app.require_role('editor') end;
  v_id bigint := (p->>'id')::bigint;
  v_base int := (p->>'base_rev_no')::int;
  v_title text := app.clean_title(p->>'title');
  v_content text := p->>'content';
  v_note text := nullif(btrim(coalesce(p->>'change_note', p->>'reason', '')), '');
  v_request uuid := (p->>'request_id')::uuid;
  v_delegate uuid := app.lock_ai_delegation(v_actor);
  d public.documents;
  v_head public.doc_revisions;
  v_previous public.doc_revisions;
  v_rev bigint;
  v_name text;
begin
  if v_request is not null or v_delegate is not null then
    perform pg_advisory_xact_lock(hashtext('ai_quota:' || v_actor::text));
  end if;
  if v_request is not null then
    select * into v_previous from public.doc_revisions where created_by = v_actor and request_id = v_request;
    if found then
      if (v_previous.document_id, v_previous.title, v_previous.content, v_previous.change_note)
         is distinct from (v_id, v_title, v_content, v_note) then
        perform app.fail('PT409', '요청 ID에 다른 내용이 저장돼 있습니다.');
      end if;
      return jsonb_build_object('rev_no', v_previous.rev_no, 'rev_id', v_previous.id, 'duplicate', true);
    end if;
  end if;
  d := app.lock_document(v_id);
  perform app.check_document_kind(d.kind, p_v2, v_delegate is not null, false);
  perform app.validate_content(d.kind, v_content);
  if v_delegate is not null then
    if length(coalesce(v_note, '')) < 2 then perform app.fail('PT422', 'AI 저장 사유는 2자 이상 적으세요.'); end if;
    v_note := app.require_reason(v_note);
    perform app.check_ai_quota(v_actor, v_content);
  end if;
  select * into v_head from public.doc_revisions where id = d.head_rev_id;
  if v_base is distinct from d.head_rev_no then
    select display_name into v_name from public.profiles where id = v_head.created_by;
    perform app.fail('PT409', format('%s님이 먼저 저장했습니다 (리비전 %s).', v_name, d.head_rev_no),
      jsonb_build_object('reason', 'stale_base', 'head_rev_no', d.head_rev_no, 'by', v_name, 'at', v_head.created_at,
        'saved_by', v_name, 'saved_at', v_head.created_at));
  end if;
  if v_head.title = v_title and v_head.content = v_content and v_request is null then
    return jsonb_build_object('rev_no', d.head_rev_no, 'rev_id', d.head_rev_id, 'unchanged', true, 'duplicate', false);
  end if;
  insert into public.doc_revisions (document_id, rev_no, title, content, change_note, created_by, ai_delegator, request_id, search_text)
    values (v_id, d.head_rev_no + 1, v_title, v_content, v_note, v_actor, v_delegate, v_request, app.extract_search_text(d.kind, v_content))
    returning id into v_rev;
  perform app.sync_revision_attachments(v_rev, v_id, v_content);
  update public.documents set head_rev_no = d.head_rev_no + 1, head_rev_id = v_rev, title = v_title,
    updated_at = now(), updated_by = v_actor where id = v_id;
  perform app.after_revision_saved(v_rev);
  perform app.log(v_actor, 'revision', v_rev::text, 'save_revision', format('%s 저장 (리비전 %s)', v_title, d.head_rev_no + 1),
    v_note, null, v_id,
    jsonb_build_object('rev_no', d.head_rev_no + 1, 'title', v_title, 'bytes', octet_length(v_content), 'title_changed', v_head.title <> v_title)
    || case when v_delegate is null then '{}'::jsonb else jsonb_build_object('by_ai', true, 'delegator', v_delegate, 'request_id', v_request) end);
  return jsonb_build_object('rev_no', d.head_rev_no + 1, 'rev_id', v_rev, 'unchanged', false, 'duplicate', false);
end $$;

create or replace function public.create_document(p_parent_id bigint, p_discipline text, p_title text, p_content text default '') returns bigint
language sql security definer set search_path = '' as $$
  select (app.create_document_core(jsonb_build_object('parent_id', p_parent_id, 'discipline', p_discipline, 'title', p_title, 'content', p_content), false)->>'id')::bigint
$$;
create or replace function public.save_document(p_id bigint, p_base_rev_no int, p_title text, p_content text, p_change_note text default null) returns jsonb
language sql security definer set search_path = '' as $$
  select app.save_document_core(jsonb_build_object('id', p_id, 'base_rev_no', p_base_rev_no, 'title', p_title, 'content', p_content, 'change_note', p_change_note), false)
    - 'duplicate' - 'reason'
$$;
create function public.create_document_v2(p jsonb) returns jsonb
language sql security definer set search_path = '' as $$ select app.create_document_core(p, true) $$;
create function public.save_document_v2(p jsonb) returns jsonb
language sql security definer set search_path = '' as $$ select app.save_document_core(p, true) $$;

create or replace function app.sync_revision_attachments(p_revision_id bigint, p_document_id bigint, p_content text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_refs uuid[] := app.attachment_refs((select kind from public.documents where id = p_document_id), p_content);
  v_missing uuid;
begin
  perform 1 from public.attachments where id = any(v_refs) order by id for share;
  if exists (select 1 from public.attachments where id = any(v_refs) and purging_at is not null) then
    perform app.fail('PT409', '정리 중인 첨부가 있습니다.');
  end if;
  select r into v_missing from unnest(v_refs) r
  where not exists (select 1 from public.attachments a where a.id = r and a.document_id = p_document_id)
  limit 1;
  if v_missing is not null then
    perform app.fail('PT422', format('본문이 이 문서에 등록되지 않은 첨부(%s)를 참조합니다.', v_missing));
  end if;
  insert into public.revision_attachments (revision_id, attachment_id, document_id)
  select p_revision_id, r, p_document_id from unnest(v_refs) r;
end $$;

create or replace function public.publish_document(p_id bigint, p_rev_no int, p_publish_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_note text := app.require_reason(p_publish_note);
  d public.documents;
  r public.doc_revisions;
  v_version int;
begin
  d := app.lock_document(p_id);
  if p_rev_no is distinct from d.head_rev_no then
    perform app.fail('PT409', format('최신 리비전(%s)만 확정할 수 있습니다. 화면을 새로 고치세요.', d.head_rev_no),
      jsonb_build_object('head_rev_no', d.head_rev_no));
  end if;
  select * into r from public.doc_revisions where id = d.head_rev_id;
  if r.version_no is not null then
    perform app.fail('PT422', format('이 리비전은 이미 v%s로 확정됐습니다.', r.version_no));
  end if;
  perform app.check_publish(r.id);
  -- 본문의 첨부 참조가 모두 이 문서에 등록돼 있는지 다시 확인
  if exists (
    select 1 from unnest(app.attachment_refs(d.kind, r.content)) a
    where not exists (select 1 from public.revision_attachments ra where ra.revision_id = r.id and ra.attachment_id = a)
  ) then
    perform app.fail('PT422', '본문의 첨부 참조 중 등록되지 않은 것이 있습니다.');
  end if;
  select coalesce(max(version_no), 0) + 1 into v_version from public.doc_revisions where document_id = p_id;
  update public.doc_revisions
    set version_no = v_version, published_at = now(), published_by = v_actor, publish_note = v_note
    where id = r.id;
  update public.documents set latest_published_rev_id = r.id, updated_at = now(), updated_by = v_actor where id = p_id;
  perform app.log(v_actor, 'revision', r.id::text, 'publish', format('%s v%s 확정', r.title, v_version), v_note, null, p_id,
    jsonb_build_object('rev_no', r.rev_no, 'version_no', v_version, 'revision_id', r.id));
  return jsonb_build_object('version_no', v_version, 'revision_id', r.id);
end $$;

create or replace function public.register_attachment(p_document_id bigint, p_storage_path text, p_original_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  d public.documents;
  o record;
  v_id uuid;
  v_name text := left(btrim(coalesce(p_original_name, '')), 200);
begin
  d := app.lock_document(p_document_id);
  if (not app.valid_attachment_path(p_storage_path)
      and not exists (select 1 from public.attachments where storage_path = p_storage_path and document_id = p_document_id))
     or split_part(p_storage_path, '/', 2) <> p_document_id::text then
    perform app.fail('PT422', '첨부 경로가 올바르지 않습니다.');
  end if;
  select so.owner, so.owner_id, so.metadata into o
    from storage.objects so where so.bucket_id = 'attachments' and so.name = p_storage_path;
  if not found then
    perform app.fail('PT404', '업로드된 파일을 찾을 수 없습니다.');
  end if;
  if coalesce(o.owner::text, o.owner_id) is distinct from v_actor::text then
    perform app.fail('PT403', '본인이 올린 파일만 등록할 수 있습니다.');
  end if;
  v_id := substring(p_storage_path from '([0-9a-f-]{36})\.[a-z]+$')::uuid;
  if exists (select 1 from public.attachments where storage_path = p_storage_path) then
    return v_id;
  end if;
  perform pg_advisory_xact_lock(hashtext('attachment_storage_budget'));
  update app.storage_usage_cache set bytes = (select coalesce(sum(size_bytes),0) from public.attachments), measured_at = clock_timestamp()
    where measured_at < clock_timestamp() - interval '10 minutes';
  update app.storage_usage_cache set bytes = bytes + coalesce((o.metadata->>'size')::bigint,0);
  if not app.is_admin(v_actor) and app.read_usage_level() in ('limit', 'danger') then
    perform app.fail('PT507', '첨부 저장 공간 제한에 도달했습니다.');
  end if;
  if (select bytes from app.storage_usage_cache) > 1073741824 then
    perform app.fail('PT507', '첨부 저장 공간이 가득 찼습니다.');
  end if;
  if v_name = '' then
    v_name := v_id::text;
  end if;
  insert into public.attachments (id, document_id, storage_path, original_name, mime, size_bytes, created_by)
    values (v_id, p_document_id, p_storage_path, v_name,
            coalesce(o.metadata ->> 'mimetype', 'application/octet-stream'),
            coalesce((o.metadata ->> 'size')::bigint, 0), v_actor);
  perform app.log(v_actor, 'attachment', v_id::text, 'create', format('%s에 첨부 추가: %s', d.title, v_name), null, null, p_document_id,
    jsonb_build_object('mime', o.metadata ->> 'mimetype', 'size', (o.metadata ->> 'size')::bigint));
  return v_id;
end $$;

create or replace function public.set_build_status(p_id bigint, p_status text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_is_admin boolean := app.is_admin(v_actor);
  b public.builds;
  v_open int;
  v_unpinned int;
  v_reason text;
  v_warnings jsonb := '[]'::jsonb;
  v_action text := 'status';
  v_data jsonb;
begin
  select * into b from public.builds where id = p_id for update;
  if not found then
    perform app.fail('PT404', '빌드를 찾을 수 없습니다.');
  end if;
  if p_status = b.status then
    return jsonb_build_object('status', b.status, 'warnings', v_warnings);
  end if;
  select count(*) filter (where status in ('todo', 'in_progress')),
         count(*) filter (where status in ('todo', 'in_progress') and document_id is not null and pinned_revision_id is null)
    into v_open, v_unpinned
    from public.build_items where build_id = p_id;

  if b.status = 'planned' and p_status = 'active' then
    if v_unpinned > 0 then
      v_warnings := v_warnings || jsonb_build_array(format('확정 버전이 고정되지 않은 항목이 %s개 있습니다.', v_unpinned));
    end if;
  elsif b.status = 'active' and p_status = 'done' then
    v_reason := app.require_reason(p_reason);
    if b.first_done_at is not null and not v_is_admin then
      perform app.fail('PT403', '되돌린 빌드는 관리자만 다시 완료할 수 있습니다.');
    end if;
    if v_open > 0 then
      perform app.fail('PT422', format('미완료 항목이 %s개 있습니다. 이관하거나 제외(사유)한 뒤 완료하세요.', v_open),
        jsonb_build_object('open_items', v_open));
    end if;
    v_action := 'complete';
  elsif b.status = 'done' and p_status = 'active' then
    v_reason := app.require_reason(p_reason);
    if not v_is_admin then
      perform app.fail('PT403', '완료된 빌드는 관리자만 되돌릴 수 있습니다.');
    end if;
    v_action := 'reopen';
  elsif b.status = 'done' and p_status = 'archived' then
    v_reason := app.require_reason(p_reason);
    if not v_is_admin then
      perform app.fail('PT403', '완료된 빌드는 관리자만 보관할 수 있습니다.');
    end if;
  elsif b.status = 'planned' and p_status = 'archived' then
    v_reason := app.require_reason(p_reason);
    if v_open > 0 then
      perform app.fail('PT422', format('미완료 항목이 %s개 있습니다. 이관하거나 제외(사유)한 뒤 보관하세요.', v_open),
        jsonb_build_object('open_items', v_open));
    end if;
  else
    perform app.fail('PT422', format('빌드 상태를 %s에서 %s(으)로 바꿀 수 없습니다.', b.status, p_status));
  end if;

  if p_status in ('done', 'archived') then perform app.check_build_close(p_id); end if;
  update public.builds
    set status = p_status,
        first_done_at = case when p_status = 'done' then coalesce(first_done_at, now()) else first_done_at end,
        closed_at = case when p_status in ('done', 'archived') then now() when p_status = 'active' then null else closed_at end,
        closed_by = case when p_status in ('done', 'archived') then v_actor when p_status = 'active' then null else closed_by end,
        updated_at = now(), updated_by = v_actor
    where id = p_id;

  v_data := jsonb_build_object('before', b.status, 'after', p_status);
  if v_action = 'complete' then
    v_data := v_data || jsonb_build_object('snapshot', app.build_snapshot(p_id), 'first_completion', b.first_done_at is null);
  end if;
  perform app.log(v_actor, 'build', p_id::text, v_action,
    case v_action
      when 'complete' then format('빌드 %s 완료%s', b.name, case when b.first_done_at is null then '' else ' (재완료)' end)
      when 'reopen' then format('빌드 %s 되돌림 (완료 → 개발 중)', b.name)
      else format('빌드 %s 상태 변경: %s → %s', b.name, b.status, p_status) end,
    coalesce(v_reason, nullif(btrim(coalesce(p_reason, '')), '')), p_id, null, v_data);
  return jsonb_build_object('status', p_status, 'warnings', v_warnings);
end $$;
create or replace function public.delete_build(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  b public.builds;
begin
  select * into b from public.builds where id = p_id for update;
  if not found then
    perform app.fail('PT404', '빌드를 찾을 수 없습니다.');
  end if;
  if b.status not in ('planned', 'active') or b.first_done_at is not null then
    perform app.fail('PT422', '완료 이력이 있는 빌드는 삭제할 수 없습니다. 보관하세요.');
  end if;
  if exists (select 1 from public.build_items where build_id = p_id) then
    perform app.fail('PT422', '항목이 있는 빌드는 삭제할 수 없습니다.');
  end if;
  perform app.check_build_delete(p_id);
  delete from public.categories where build_id = p_id;
  delete from public.builds where id = p_id;
  perform app.log(v_actor, 'build', p_id::text, 'delete', format('빌드 %s 삭제', b.name), null, p_id, null,
    jsonb_build_object('name', b.name));
end $$;
create or replace function public.delete_item(p_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  i public.build_items := app.lock_item_for_write(p_id, v_actor);
begin
  if i.status not in ('todo', 'dropped') then
    perform app.fail('PT422', '진행 전이거나 제외된 항목만 삭제할 수 있습니다. 그 외에는 제외(dropped)로 바꾸세요.');
  end if;
  if i.carried_from_item_id is not null or exists (select 1 from public.build_items where carried_from_item_id = p_id) then
    perform app.fail('PT422', '이관 기록이 있는 항목은 삭제할 수 없습니다. 제외(dropped)로 바꾸세요.');
  end if;
  perform app.on_item_deleting(p_id);
  delete from public.build_items where id = p_id;
  perform app.log(v_actor, 'item', p_id::text, 'delete', format('항목 삭제: %s', i.title), v_reason, i.build_id, i.document_id,
    jsonb_build_object('before', app.item_json(i)));
end $$;
create or replace function public.carry_over_items(
  p_source_build_id bigint, p_target_build_id bigint, p_item_ids bigint[] default null,
  p_repin_latest boolean default false, p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  v_src public.builds;
  v_dst public.builds;
  v_bid bigint;
  i public.build_items;
  v_cat_name text;
  v_new_cat bigint;
  v_pin bigint;
  v_latest bigint;
  v_new_id bigint;
  v_map jsonb := '[]'::jsonb;
  v_count int := 0;
begin
  if p_target_build_id is null then
    perform app.fail('PT422', '이관 대상 빌드를 고르세요. 미배정으로 빼려면 "미배정으로" 기능을 쓰세요.');
  end if;
  if p_source_build_id = p_target_build_id then
    perform app.fail('PT422', '같은 빌드로는 이관할 수 없습니다.');
  end if;
  -- 빌드는 id 오름차순으로 잠근다
  for v_bid in select unnest(array[p_source_build_id, p_target_build_id]) order by 1 loop
    if v_bid = p_source_build_id then
      v_src := app.lock_build_for_write(v_bid, v_actor);
    else
      v_dst := app.lock_build_for_write(v_bid, v_actor);
    end if;
  end loop;

  if p_item_ids is not null and exists (
       select 1 from unnest(p_item_ids) x
       where not exists (select 1 from public.build_items b
                         where b.id = x and b.build_id = p_source_build_id and b.status in ('todo', 'in_progress'))) then
    perform app.fail('PT422', '이 빌드의 진행 전·진행 중 항목만 이관할 수 있습니다.');
  end if;

  for i in
    select * from public.build_items
    where build_id = p_source_build_id and status in ('todo', 'in_progress')
      and (p_item_ids is null or id = any (p_item_ids))
    order by id
    for update
  loop
    v_new_cat := null;
    if i.category_id is not null then
      select name into v_cat_name from public.categories where id = i.category_id;
      select id into v_new_cat from public.categories where build_id = p_target_build_id and name = v_cat_name;
      if v_new_cat is null then
        insert into public.categories (build_id, name, sort_order)
          values (p_target_build_id, v_cat_name,
                  (select coalesce(max(sort_order), 0) + 1 from public.categories where build_id = p_target_build_id))
          returning id into v_new_cat;
      end if;
    end if;
    v_pin := i.pinned_revision_id;
    if p_repin_latest and i.document_id is not null then
      select latest_published_rev_id into v_latest from public.documents where id = i.document_id;
      if v_latest is not null and v_latest is distinct from v_pin then
        v_pin := v_latest;
      end if;
    end if;
    insert into public.build_items (build_id, category_id, title, discipline, kind, status, scope_note, document_id,
                                    pinned_revision_id, carried_from_item_id, sort_order, created_by, updated_by)
      values (p_target_build_id, v_new_cat, i.title, i.discipline, i.kind, i.status, i.scope_note, i.document_id,
              v_pin, i.id,
              (select coalesce(max(sort_order), 0) + 1 from public.build_items
                where build_id = p_target_build_id and category_id is not distinct from v_new_cat),
              v_actor, v_actor)
      returning id into v_new_id;
    update public.build_items set status = 'carried_over', updated_at = now(), updated_by = v_actor where id = i.id;
    if v_pin is distinct from i.pinned_revision_id then
      perform app.log(v_actor, 'item', v_new_id::text, 'repin',
        format('%s: 이관하며 최신 확정 버전으로 갱신', i.title), v_reason, p_target_build_id, i.document_id,
        jsonb_build_object('from_revision_id', i.pinned_revision_id, 'to_revision_id', v_pin));
    end if;
    v_map := v_map || jsonb_build_array(jsonb_build_object('from_item_id', i.id, 'to_item_id', v_new_id, 'title', i.title));
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    perform app.fail('PT422', '이관할 항목이 없습니다.');
  end if;

  perform app.on_items_carried((select jsonb_agg(jsonb_build_object('from', p->'from_item_id', 'to', p->'to_item_id')) from jsonb_array_elements(v_map) p));
  perform app.log(v_actor, 'build', p_source_build_id::text, 'carry_over',
    format('빌드 %s → %s 이관 %s건', v_src.name, v_dst.name, v_count), v_reason, p_source_build_id, null,
    jsonb_build_object('direction', 'out', 'target_build_id', p_target_build_id, 'items', v_map, 'repin_latest', p_repin_latest));
  perform app.log(v_actor, 'build', p_target_build_id::text, 'carry_over',
    format('빌드 %s ← %s 이관 %s건', v_dst.name, v_src.name, v_count), v_reason, p_target_build_id, null,
    jsonb_build_object('direction', 'in', 'source_build_id', p_source_build_id, 'items', v_map, 'repin_latest', p_repin_latest));
  return v_map;
end $$;

create table public.comments (
  id bigint generated always as identity primary key,
  target_type text not null check (target_type in ('revision','item','issue')),
  target_id bigint not null,
  parent_id bigint references public.comments(id),
  kind text not null check (kind in ('comment','question')),
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  anchor jsonb,
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id),
  edited_at timestamptz,
  deleted_at timestamptz
);
create index comments_target on public.comments(target_type, target_id, id);
create index comments_author_date on public.comments(created_by, created_at);
alter table public.comments enable row level security;
create policy members_read on public.comments for select to authenticated using ((select app.is_member()));
grant select on public.comments to authenticated;

create table public.notification_state (
  user_id uuid primary key references public.profiles(id),
  last_seen_id bigint not null default 0 check (last_seen_id >= 0),
  updated_at timestamptz not null default now()
);
alter table public.notification_state enable row level security;
create policy notifications_self on public.notification_state for select to authenticated
  using (user_id = (select auth.uid()) and (select app.is_member()));
grant select on public.notification_state to authenticated;

create table public.edit_leases (
  document_id bigint primary key references public.documents(id),
  token uuid not null,
  generation bigint not null check (generation > 0),
  user_id uuid not null references public.profiles(id),
  client_label text not null,
  acquired_at timestamptz not null default now(),
  renewed_at timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table public.edit_leases enable row level security;
revoke all on public.edit_leases from public, anon, authenticated;

-- 문서 또는 항목을 잠그면서 댓글을 바꿀 수 있는지 검사한다.
create function app.check_comment_target(p_type text, p_id bigint) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_target bigint;
begin
  if p_type = 'revision' then
    select d.id into v_target from public.doc_revisions r join public.documents d on d.id = r.document_id
      where r.id = p_id and d.deleted_at is null for share of d;
  elsif p_type = 'item' then
    select id into v_target from public.build_items where id = p_id for share;
  else
    perform app.fail('PT422', '댓글을 달 수 없는 대상입니다.');
  end if;
  if not found then perform app.fail('PT404', '댓글 대상을 찾을 수 없거나 삭제되었습니다.'); end if;
  return v_target;
end $$;

create function public.add_comment(p_target_type text, p_target_id bigint, p_body text, p_kind text, p_parent_id bigint, p_anchor jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_target bigint := app.check_comment_target(p_target_type, p_target_id);
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('comment_author:' || v_actor::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('comment_target:' || p_target_type || ':' || p_target_id::text, 0));
  if p_kind is null or p_kind not in ('comment','question') or char_length(btrim(coalesce(p_body,''))) not between 1 and 4000 then
    perform app.fail('PT422', '댓글 종류를 선택하고 내용을 1~4,000자로 입력하세요.');
  end if;
  if p_parent_id is not null and not exists (
    select 1 from public.comments c where c.id = p_parent_id and c.target_type = p_target_type
      and c.target_id = p_target_id and c.parent_id is null and c.deleted_at is null for share
  ) then
    perform app.fail('PT422', '같은 대상의 최상위 댓글에만 답글을 달 수 있습니다.');
  end if;
  if p_anchor is not null and (
    p_target_type <> 'revision' or not exists (select 1 from public.documents where id = v_target and kind = 'canvas')
    or jsonb_typeof(p_anchor) <> 'object' or jsonb_typeof(p_anchor->'x') is distinct from 'number'
    or jsonb_typeof(p_anchor->'y') is distinct from 'number'
    or (p_anchor ? 'element_id' and (jsonb_typeof(p_anchor->'element_id') <> 'string' or length(p_anchor->>'element_id') > 64))
  ) then
    perform app.fail('PT422', '핀 좌표는 캔버스 리비전에만 사용할 수 있습니다.');
  end if;
  if (select count(*) from public.comments where target_type = p_target_type and target_id = p_target_id) >= 500
    or (select count(*) from public.comments where created_by = v_actor and created_at >= now() - interval '24 hours') >= 300 then
    perform app.fail('PT429', '댓글 한도에 도달했습니다.');
  end if;
  insert into public.comments(target_type, target_id, parent_id, kind, body, anchor, created_by)
    values (p_target_type, p_target_id, p_parent_id, p_kind, btrim(p_body), p_anchor, v_actor) returning id into v_id;
  perform app.log(v_actor, 'comment', v_id::text, 'comment', '댓글 작성', null, null,
    case when p_target_type = 'revision' then v_target end, jsonb_build_object('target_type', p_target_type, 'target_id', p_target_id));
  return v_id;
end $$;

create function app.lock_comment(p_id bigint) returns public.comments
language plpgsql security definer set search_path = '' as $$
declare c public.comments;
begin
  select * into c from public.comments where id = p_id and deleted_at is null;
  if not found then perform app.fail('PT404', '댓글을 찾을 수 없습니다.'); end if;
  perform app.check_comment_target(c.target_type, c.target_id);
  select * into c from public.comments where id = p_id and deleted_at is null for update;
  if not found then perform app.fail('PT404', '댓글을 찾을 수 없습니다.'); end if;
  return c;
end $$;

create function public.edit_comment(p_id bigint, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := app.require_human(); c public.comments := app.lock_comment(p_id);
begin
  if c.created_by <> v_actor or c.created_at < now() - interval '15 minutes' then
    perform app.fail('PT403', '작성자는 15분 안에 댓글을 수정할 수 있습니다.');
  end if;
  if char_length(btrim(coalesce(p_body,''))) not between 1 and 4000 then
    perform app.fail('PT422', '내용을 1~4,000자로 입력하세요.');
  end if;
  update public.comments set body = btrim(p_body), edited_at = now() where id = p_id;
  perform app.log(v_actor, 'comment', p_id::text, 'comment', '댓글 수정');
end $$;

create function public.delete_comment(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := app.require_human(); c public.comments := app.lock_comment(p_id);
begin
  if c.created_by <> v_actor and not app.is_admin(v_actor) then
    perform app.fail('PT403', '작성자 또는 관리자만 댓글을 삭제할 수 있습니다.');
  end if;
  update public.comments set deleted_at = now() where id = p_id;
  perform app.log(v_actor, 'comment', p_id::text, 'comment_delete', '댓글 삭제');
end $$;

create function public.set_comment_resolved(p_id bigint, p_resolved boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  c public.comments := app.lock_comment(p_id);
  v_owner uuid;
begin
  if c.kind <> 'question' or c.parent_id is not null or p_resolved is null then
    perform app.fail('PT422', '최상위 질문만 해결하거나 다시 열 수 있습니다.');
  end if;
  if c.target_type = 'revision' then
    select created_by into v_owner from public.doc_revisions where id = c.target_id;
  elsif c.target_type = 'item' then
    select created_by into v_owner from public.build_items where id = c.target_id;
  end if;
  if v_actor <> c.created_by and v_actor is distinct from v_owner and app.my_role() not in ('editor', 'admin') then
    perform app.fail('PT403', '질문 상태를 바꿀 수 없습니다.');
  end if;
  if (c.resolved_at is not null) = p_resolved then return; end if;
  update public.comments set resolved_at = case when p_resolved then now() end,
    resolved_by = case when p_resolved then v_actor end where id = p_id;
  perform app.log(v_actor, 'comment', p_id::text, 'comment_resolve', '질문 상태 변경', null, null, null,
    jsonb_build_object('resolved', p_resolved));
end $$;

revoke execute on all functions in schema app from public, anon;
revoke execute on function public.approve_user_v2(jsonb), public.set_ai_delegate(uuid,uuid,text),
  public.record_backup_v2(text), public.update_app_meta_v2(jsonb), public.create_document_v2(jsonb), public.save_document_v2(jsonb),
  public.add_comment(text,bigint,text,text,bigint,jsonb), public.edit_comment(bigint,text), public.delete_comment(bigint),
  public.set_comment_resolved(bigint,boolean) from public, anon;
grant execute on function public.approve_user_v2(jsonb), public.set_ai_delegate(uuid,uuid,text),
  public.record_backup_v2(text), public.update_app_meta_v2(jsonb), public.create_document_v2(jsonb), public.save_document_v2(jsonb),
  public.add_comment(text,bigint,text,text,bigint,jsonb), public.edit_comment(bigint,text), public.delete_comment(bigint),
  public.set_comment_resolved(bigint,boolean) to authenticated;

notify pgrst, 'reload schema';
