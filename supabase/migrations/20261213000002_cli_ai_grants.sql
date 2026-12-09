-- v0.5.0 CLI S2 (docs/DESIGN-ai-cli.md 5.4, 6.3)
-- AI 능력(capability), 쓰기 게이트, AI 실효 역할, 캔버스·Storage·알림·Edge 정합.
-- 사람 계정의 동작은 바뀌지 않는다. 게이트 래퍼는 20261213000003(생성)이 만든다.

-- ── 능력 목록 ──
create function app.ai_capabilities() returns text[]
language sql immutable set search_path = '' as $$
  select array['doc.write', 'doc.canvas', 'doc.publish', 'doc.delete', 'lease', 'comment', 'issue.write',
    'issue.delete', 'attachment', 'calendar', 'review', 'ack', 'notify', 'build.write', 'build.bulk',
    'build.close', 'admin.users', 'admin.settings', 'admin.ops', 'profile']
$$;

create table public.ai_grants (
  ai_user uuid not null references public.profiles(id) on delete cascade,
  capability text not null check (capability = any (app.ai_capabilities())),
  granted_by uuid references public.profiles(id),
  reason text,
  granted_at timestamptz not null default now(),
  expires_at timestamptz,
  primary key (ai_user, capability)
);
alter table public.ai_grants enable row level security;
revoke all on public.ai_grants from anon, authenticated;
grant select on public.ai_grants to authenticated;
create policy ai_grants_read on public.ai_grants for select to authenticated
  using (ai_user = (select auth.uid()) or (select app.my_role()) = 'admin');

-- ── RPC → 능력 (게이트가 쓴다). cap = 'human.only'이면 AI는 항상 거절 ──
create table app.pt_ops (
  op text primary key,
  cap text not null check (cap = 'human.only' or cap = any (app.ai_capabilities())),
  is_write boolean not null default true
);
insert into app.pt_ops (op, cap, is_write) values
  -- 기획서
  ('create_document_v2', 'doc.write', true), ('save_document_v2', 'doc.write', true),
  ('update_document_meta', 'doc.write', true), ('update_document_meta_v2', 'doc.write', true),
  ('move_document', 'doc.write', true), ('reorder_documents', 'doc.write', true),
  ('assign_document', 'doc.write', true), ('unassign_document', 'doc.write', true),
  ('publish_document', 'doc.publish', true),
  ('delete_document_v2', 'doc.delete', true), ('restore_document', 'doc.delete', true),
  ('acquire_edit_lease', 'lease', true), ('renew_edit_lease', 'lease', true),
  ('release_edit_lease', 'lease', true), ('take_over_edit_lease', 'lease', true),
  -- 댓글
  ('add_comment', 'comment', true), ('edit_comment', 'comment', true), ('delete_comment', 'comment', true),
  ('set_comment_resolved', 'comment', true),
  -- 이슈
  ('create_issue', 'issue.write', true), ('update_issue', 'issue.write', true), ('move_issue', 'issue.write', true),
  ('set_issue_build', 'issue.write', true), ('watch_issue', 'issue.write', true),
  ('add_issue_dependency', 'issue.write', true), ('remove_issue_dependency', 'issue.write', true),
  ('link_issue_spec', 'issue.write', true), ('unlink_issue_spec', 'issue.write', true),
  ('repin_issue_spec', 'issue.write', true), ('create_issues_from_revision', 'issue.write', true),
  ('delete_issue_v2', 'issue.delete', true),
  -- 첨부·일정·검토·열람 확인·알림
  ('register_attachment', 'attachment', true), ('register_issue_attachment', 'attachment', true),
  ('create_calendar_event', 'calendar', true), ('update_calendar_event', 'calendar', true),
  ('delete_calendar_event', 'calendar', true),
  ('request_revision_review', 'review', true), ('cancel_revision_review', 'review', true),
  ('decide_revision_review', 'review', true),
  ('request_item_ack', 'ack', true), ('ack_document', 'ack', true), ('ack_item', 'ack', true),
  ('mark_notification_read', 'notify', true), ('mark_notifications_seen', 'notify', true),
  ('mark_entity_seen', 'notify', true), ('save_my_notification_prefs', 'notify', true),
  -- 빌드·카테고리·항목
  ('create_build', 'build.write', true), ('update_build_v2', 'build.write', true), ('rename_build', 'build.write', true),
  ('create_category', 'build.write', true), ('rename_category', 'build.write', true),
  ('move_category', 'build.write', true), ('reorder_categories', 'build.write', true),
  ('create_item', 'build.write', true), ('update_item', 'build.write', true), ('move_item', 'build.write', true),
  ('reorder_items', 'build.write', true), ('repin_item', 'build.write', true),
  ('set_item_external_link', 'build.write', true), ('assign_item_to_build', 'build.write', true),
  ('unassign_item_from_build', 'build.write', true),
  ('carry_over_items', 'build.bulk', true),
  ('set_build_status', 'build.close', true), ('close_build_v2', 'build.close', true),
  ('delete_build_v2', 'build.close', true), ('delete_category_v2', 'build.close', true),
  ('delete_item_v2', 'build.close', true),
  -- 관리자
  ('approve_user_v2', 'admin.users', true), ('set_user_role', 'admin.users', true),
  ('set_user_status', 'admin.users', true), ('reassign_issues_admin', 'admin.users', true),
  ('list_users_admin', 'admin.users', false), ('list_ai_delegates_admin', 'admin.users', false),
  ('set_ai_delegate', 'human.only', true),
  ('save_doc_template', 'admin.settings', true), ('delete_doc_template', 'admin.settings', true),
  ('reorder_doc_templates', 'admin.settings', true), ('save_discipline_settings', 'admin.settings', true),
  ('set_signup_code', 'admin.settings', true), ('update_app_meta_v2', 'admin.settings', true),
  ('get_usage_admin', 'admin.ops', false), ('get_egress_estimate_admin', 'admin.ops', false),
  ('get_orphans_admin', 'admin.ops', false), ('get_admin_badges', 'admin.ops', false),
  ('claim_orphans_admin', 'admin.ops', true), ('finish_orphans_admin', 'admin.ops', true),
  ('update_my_profile', 'profile', true);

-- ── AI 실효 역할 (게이트가 같은 트랜잭션에만 설정) ──
create function app.ai_gate_role() returns text
language plpgsql stable set search_path = '' as $$
declare v text := current_setting('pt.ai_role', true);
begin
  if v is null or v = '' or split_part(v, ':', 1) <> txid_current()::text then return null; end if;
  return split_part(v, ':', 2);
end $$;

create or replace function app.principal() returns table(uid uuid, role text, is_ai boolean, delegate uuid)
language sql stable security definer set search_path = '' as $$
  select p.id,
    case when p.is_ai and app.ai_gate_role() in ('admin', 'editor') then app.ai_gate_role() else p.role end,
    p.is_ai, p.delegate_of
  from public.profiles p left join public.profiles d on d.id = p.delegate_of
  where p.id = auth.uid() and p.status = 'active' and not p.must_change_password
    and (not p.is_ai or (d.status = 'active' and not d.must_change_password and not d.is_ai
      and d.role in ('admin', 'editor')))
$$;

create function app.ai_can(p_cap text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from app.principal() pr
    join public.ai_grants g on g.ai_user = pr.uid
    where pr.is_ai and g.capability = p_cap and (g.expires_at is null or g.expires_at > now()))
$$;

-- 사람 판정은 그대로. AI는 ① 게이트가 admin 실효 역할을 준 같은 트랜잭션의 본인, 또는
-- ② service 문맥(Edge Function, auth.uid() 없음)에서 admin.users 능력이 있고 위임자가 관리자인 경우.
create or replace function app.is_admin(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.profiles where id = p_uid
      and status = 'active' and not must_change_password and not is_ai and role = 'admin')
    or (p_uid = auth.uid() and app.ai_gate_role() = 'admin'
      and exists (select 1 from app.principal() pr where pr.is_ai))
    or (auth.uid() is null and exists (
      select 1 from public.profiles a join public.profiles d on d.id = a.delegate_of
      join public.ai_grants g on g.ai_user = a.id and g.capability = 'admin.users'
        and (g.expires_at is null or g.expires_at > now())
      where a.id = p_uid and a.is_ai and a.status = 'active' and not a.must_change_password
        and d.status = 'active' and not d.must_change_password and not d.is_ai and d.role = 'admin'))
$$;

-- ── 쓰기 게이트 ──
create function app.pt_gate(p_op text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  o app.pt_ops;
  pr record;
  v_role text := '';
  v_nested boolean := app.ai_gate_role() is not null;  -- 다른 래퍼 안에서 불린 호출
begin
  select * into o from app.pt_ops where op = p_op;
  if not found then perform app.fail('PT403', '등록되지 않은 작업입니다.'); end if;
  select * into pr from app.principal();
  if not found then return; end if;  -- 비회원: 원래 함수가 거절한다
  if pr.is_ai then
    if o.cap = 'human.only' then
      perform app.fail('PT403', '사람 관리자만 할 수 있는 작업입니다.', jsonb_build_object('reason', 'human_only'));
    end if;
    if not app.ai_can(o.cap) then
      perform app.fail('PT403', format('AI 계정에 %s 능력이 없습니다.', o.cap),
        jsonb_build_object('reason', 'ai_capability', 'capability', o.cap));
    end if;
    select d.role into v_role from public.profiles d where d.id = pr.delegate;
  end if;
  -- 래퍼가 호출 전 값을 되돌린다. 사람은 역할 없이 '진행 중' 표시만 남는다.
  perform set_config('pt.ai_role', txid_current()::text || ':' || coalesce(v_role, ''), true);
  if v_nested or not o.is_write then return; end if;
  if pr.is_ai then perform app.tick_ai_write(pr.uid, p_op); end if;
  perform app.check_request_receipt(pr.uid, p_op);
end $$;

-- AI 계정의 권한·상태는 사람 관리자만 바꾼다(래퍼 사전 검사).
create function app.guard_ai_target(p_actor uuid, p_target uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if exists (select 1 from public.profiles where id = p_target and is_ai)
     and exists (select 1 from public.profiles where id = coalesce(p_actor, auth.uid()) and is_ai) then
    perform app.fail('PT403', 'AI 계정의 권한·상태는 사람 관리자만 바꿀 수 있습니다.', jsonb_build_object('reason', 'human_only'));
  end if;
end $$;

-- ── 기획서: AI 캔버스, 캔버스 본문 상한, AI 저장 집계 범위 ──
create or replace function app.check_document_kind(p_kind text, p_v2 boolean, p_ai boolean, p_creating boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'markdown' then return; end if;
  if not p_v2 then perform app.fail('PT426', '앱을 업데이트하세요.'); end if;
  if p_ai and not app.ai_can('doc.canvas') then perform app.fail('PT403', 'AI 계정에 doc.canvas 능력이 없습니다.',
    jsonb_build_object('reason', 'ai_capability', 'capability', 'doc.canvas')); end if;
  if p_kind = 'canvas' and not coalesce((select (features->>'canvas')::boolean from public.app_meta where id),false) then
    perform app.fail('PT422', '캔버스 기능이 꺼져 있습니다.');
  end if;
  if p_kind = 'canvas' and (app.refresh_usage() in ('limit','danger')
      or (p_creating and (select count(*) from public.documents where kind = 'canvas' and deleted_at is null) >= 100)) then
    perform app.fail('PT507', '캔버스 저장 한도에 도달했습니다.');
  end if;
end $$;

create function app.looks_like_canvas(p_content text) returns boolean
language plpgsql immutable set search_path = '' as $$
begin
  if p_content is null or left(ltrim(p_content), 1) <> '{' then return false; end if;
  return (p_content::jsonb) ? 'elements';
exception when others then
  return false;
end $$;

create or replace function app.check_ai_quota(p_uid uuid, p_content text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_hour int; v_day int; v_bytes bigint;
begin
  if app.refresh_usage() in ('limit', 'danger') then perform app.fail('PT507', '저장 공간 제한으로 AI 초안을 저장할 수 없습니다.'); end if;
  if app.looks_like_canvas(p_content) then
    if octet_length(p_content) > 3145728 then perform app.fail('PT422', 'AI 캔버스 본문은 3MiB 이하여야 합니다.'); end if;
  elsif octet_length(p_content) > 262144 then
    perform app.fail('PT422', 'AI 초안 본문은 256KiB 이하여야 합니다.');
  end if;
  select count(*) filter (where at >= now() - interval '1 hour'), count(*), coalesce(sum((data->>'bytes')::bigint),0)
    into v_hour, v_day, v_bytes
    from public.change_log where actor_id = p_uid and at >= now() - interval '24 hours'
      and action in ('create', 'save_revision') and entity_type in ('document', 'revision') and data->>'by_ai' = 'true';
  if v_hour >= 30 or v_day >= 60 or v_bytes + octet_length(p_content) > 10485760 then
    perform app.fail('PT429', 'AI 저장 한도를 초과했습니다.');
  end if;
end $$;

-- ── Storage: AI 업로드는 능력 + 업로드 예산(등록 전 객체 포함) ──
create function app.ai_upload_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select app.ai_can('attachment')
    and app.read_usage_level() not in ('limit', 'danger')
    and (select coalesce(sum((o.metadata->>'size')::bigint), 0) from storage.objects o
         where o.bucket_id = 'attachments' and coalesce(o.owner_id, o.owner::text) = auth.uid()::text
           and o.created_at > now() - interval '24 hours') < 50 * 1048576
    and (select count(*) from storage.objects o
         where o.bucket_id = 'attachments' and coalesce(o.owner_id, o.owner::text) = auth.uid()::text
           and o.created_at > now() - interval '24 hours'
           and not exists (select 1 from public.attachments a where a.storage_path = o.name)) < 20
$$;
revoke execute on function app.ai_upload_allowed() from public, anon;
grant execute on function app.ai_upload_allowed() to authenticated;

drop policy attachments_insert on storage.objects;
create policy attachments_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'attachments'
    and ((select app.my_role()) in ('admin', 'editor') or (select app.ai_upload_allowed()))
    and app.valid_attachment_path(name)
  );

create or replace function app.valid_issue_attachment_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  m text[] := regexp_match(p_name, '^issues/([1-9][0-9]{0,17})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif)$');
begin
  if m is null or not app.is_member() then return false; end if;
  if app.my_role() = 'ai_drafter' and not app.ai_upload_allowed() then return false; end if;
  if exists (select 1 from public.attachments where storage_path = p_name) then return false; end if;
  return exists (select 1 from public.issues where id = m[1]::bigint and deleted_at is null);
end $$;

-- ── 알림: 댓글에서 명시적으로 멘션된 AI는 받는 사람에 포함 ──
create or replace function app.notification_audience() returns trigger
language plpgsql set search_path = '' as $$
declare
  recipients uuid[] := '{}'::uuid[];
  extra uuid[] := '{}'::uuid[];
  mentions uuid[] := '{}'::uuid[];
  c public.comments;
  v_doc_ai boolean := new.data->>'by_ai' = 'true' and new.entity_type in ('document', 'revision');
begin
  if new.action in ('create','save_revision') and v_doc_ai then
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
    mentions := array(
      select (m)[1]::uuid from regexp_matches(c.body,
        '@\[[^]\r\n]{1,200}\]\(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)', 'gi') m
    );
    recipients := recipients || array(
      select created_by from public.comments
      where (id = c.parent_id or parent_id = c.parent_id) and deleted_at is null
    ) || mentions;
  else
    return new;
  end if;

  if new.action = 'publish' or v_doc_ai then
    recipients := recipients || array(
      select distinct created_by from public.doc_revisions where document_id = new.document_id
    );
  end if;

  new.data := coalesce(new.data, '{}'::jsonb) || jsonb_build_object('audience', array(
    select p.id from public.profiles p
    where (p.id = any(recipients) or p.id = any(extra))
      and p.id is distinct from new.actor_id
      and p.status = 'active' and not p.must_change_password
      and (not p.is_ai or p.id = any(mentions))
    order by coalesce(p.id = any(recipients), false) desc, p.id limit 50
  ));
  return new;
end $$;

-- 이슈 알림 대상에서 AI는 뺀다(AI는 댓글 멘션으로만 알림을 받는다).
create or replace function app.issue_audience(p_issue_id bigint, p_extra uuid default null) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct u), '{}')
  from (
    select i.assignee_id as u from public.issues i where i.id = p_issue_id and i.assignee_id is not null
    union
    select i.reporter_id as u from public.issues i where i.id = p_issue_id and i.reporter_id is not null
    union
    select w.user_id as u from public.issue_watchers w where w.issue_id = p_issue_id
    union
    select p_extra as u where p_extra is not null
  ) s
  where not exists (select 1 from public.profiles p where p.id = s.u and p.is_ai)
  limit 50
$$;

-- ── AI 계정 능력 기본 부여(백필 + 승인 시 자동) ──
insert into public.ai_grants (ai_user, capability, reason)
select p.id, c, 'v0.5.0 기본 부여' from public.profiles p cross join unnest(app.ai_capabilities()) c
where p.is_ai
on conflict do nothing;

create function app.trg_ai_default_grants() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_ai and (tg_op = 'INSERT' or old.is_ai is distinct from new.is_ai
      or (old.approved_at is null and new.approved_at is not null)) then
    insert into public.ai_grants (ai_user, capability, granted_by, reason)
    select new.id, c, new.approved_by, '기본 부여' from unnest(app.ai_capabilities()) c
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger profiles_ai_default_grants after insert or update on public.profiles
for each row execute function app.trg_ai_default_grants();

-- ── 읽기: 내 능력·헤더 확인 ──
create function public.get_my_caps() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare pr record; v_delegate_role text;
begin
  select * into pr from app.principal();
  if not found then perform app.fail('PT403', '활성 사용자만 조회할 수 있습니다.'); end if;
  if pr.is_ai then select role into v_delegate_role from public.profiles where id = pr.delegate; end if;
  return jsonb_build_object(
    'uid', pr.uid, 'role', pr.role, 'is_ai', pr.is_ai, 'delegate', pr.delegate, 'delegate_role', v_delegate_role,
    'effective_role', case when pr.is_ai then v_delegate_role else pr.role end,
    'capabilities', case when pr.is_ai then coalesce((select jsonb_agg(capability order by capability) from public.ai_grants
        where ai_user = pr.uid and (expires_at is null or expires_at > now())), '[]'::jsonb)
      else to_jsonb(app.ai_capabilities()) end,
    'client_seen', app.request_client() is not null,
    'request_id_seen', app.request_header('x-pt-request-id') is not null);
end $$;

-- ── 관리자: AI 능력 조회·변경 (사람 관리자만) ──
create function public.list_ai_grants_admin() returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_role('admin');
  if exists (select 1 from app.principal() where is_ai) then perform app.fail('PT403', '사람 관리자만 조회할 수 있습니다.'); end if;
  return query select jsonb_build_object('user_id', p.id, 'display_name', p.display_name, 'status', p.status,
      'delegate_of', p.delegate_of, 'delegate_name', d.display_name,
      'capabilities', coalesce((select jsonb_agg(jsonb_build_object('capability', g.capability, 'expires_at', g.expires_at,
        'granted_at', g.granted_at) order by g.capability) from public.ai_grants g where g.ai_user = p.id), '[]'::jsonb))
    from public.profiles p left join public.profiles d on d.id = p.delegate_of
    where p.is_ai order by p.display_name, p.id;
end $$;

create function public.set_ai_grants_admin(p jsonb) returns jsonb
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
begin
  if exists (select 1 from app.principal() where is_ai) then perform app.fail('PT403', '사람 관리자만 AI 능력을 바꿀 수 있습니다.'); end if;
  perform 1 from public.profiles where id = v_target and is_ai for update;
  if not found then perform app.fail('PT404', 'AI 계정을 찾을 수 없습니다.'); end if;
  if v_preset is not null and v_preset not in ('all', 'none') then perform app.fail('PT422', 'preset은 all 또는 none입니다.'); end if;
  select x into v_bad from unnest(v_add || v_remove) x where x <> all (app.ai_capabilities()) limit 1;
  if v_bad is not null then perform app.fail('PT422', format('알 수 없는 능력: %s', v_bad)); end if;
  if v_preset = 'none' then delete from public.ai_grants where ai_user = v_target; end if;
  if v_preset = 'all' then v_add := app.ai_capabilities(); end if;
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

-- ── 앱 승인 CLI 로그인 검사 (Edge Function cli-login-link가 service 역할로 부른다) ──
create function public.app_cli_login_check(p_actor uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v public.profiles; v_email text;
begin
  select * into v from public.profiles where id = p_actor for update;
  if not found or v.status <> 'active' or v.must_change_password or v.is_ai then
    perform app.fail('PT403', '활성 사람 계정만 앱 승인으로 CLI에 로그인할 수 있습니다.');
  end if;
  if (select count(*) from public.change_log where actor_id = p_actor and action = 'cli_login'
      and at > now() - interval '1 hour') >= 10 then
    perform app.fail('PT429', 'CLI 로그인 승인 한도(시간당 10회)를 초과했습니다.');
  end if;
  select email into v_email from auth.users where id = p_actor;
  if v_email is null then perform app.fail('PT404', '사용자를 찾을 수 없습니다.'); end if;
  perform app.log(p_actor, 'profile', p_actor::text, 'cli_login', 'CLI 앱 승인 로그인', null, null, null, null);
  return v_email;
end $$;

revoke execute on function app.ai_capabilities(), app.ai_gate_role(), app.ai_can(text), app.pt_gate(text),
  app.guard_ai_target(uuid, uuid), app.looks_like_canvas(text), app.trg_ai_default_grants() from public, anon, authenticated;
revoke execute on function public.get_my_caps(), public.list_ai_grants_admin(), public.set_ai_grants_admin(jsonb),
  public.app_cli_login_check(uuid) from public, anon;
grant execute on function public.get_my_caps(), public.list_ai_grants_admin(), public.set_ai_grants_admin(jsonb) to authenticated;
revoke execute on function public.app_cli_login_check(uuid) from authenticated;
grant execute on function public.app_cli_login_check(uuid) to service_role;
