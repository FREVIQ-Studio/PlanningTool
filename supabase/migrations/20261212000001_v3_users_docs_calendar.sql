-- v0.3: 사용자 삭제, 기획서 담당자·마감일, 빌드 기간, 캘린더 일정.
-- 규칙(AGENTS.md): 쓰기는 SECURITY DEFINER RPC, 읽기 뷰는 security_invoker, 기존 RPC 시그니처 유지, 뷰 열은 끝에만 추가.

-- ── 이력 종류 확장 ─────────────────────────────────────────────
alter table public.change_log drop constraint change_log_entity_type_check,
  add constraint change_log_entity_type_check check (entity_type in (
    'build', 'category', 'item', 'document', 'revision', 'attachment', 'profile', 'settings', 'comment', 'issue', 'lease',
    'calendar'
  ));
alter table public.change_log drop constraint change_log_action_check,
  add constraint change_log_action_check check (action in (
  'create','update','delete','restore','move','save_revision','publish','status','complete','reopen',
  'assign_build','unassign_build','assign_doc','unassign_doc','repin','carry_over',
  'approve_user','set_role','set_status','reset_password',
  'comment','comment_resolve','comment_delete','ack','purge_orphans','reorder','set_delegate','feature_toggle',
  'issue_create','issue_update','issue_move','issue_build','issue_delete','issue_link_spec','issue_unlink_spec',
  'issue_repin_spec','issue_reassign','lease_take_over',
  'delete_user','set_doc_plan'
));

-- ── 사용자 삭제 ───────────────────────────────────────────────
-- Auth 계정은 Edge Function(admin-delete-user)이 지운다. 프로필 행은 남겨 문서·댓글·이력의 작성자 참조를 유지하고,
-- 이름을 "삭제된 사용자"로 바꾼다. 그래서 프로필 → auth.users 외래 키를 없앤다(삭제 뒤에도 프로필이 남는다).
alter table public.profiles drop constraint if exists profiles_id_fkey;
alter table public.profiles add column deleted_at timestamptz;

create function app.trg_profiles_deleted_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.deleted_at is not null and (
    new.deleted_at is distinct from old.deleted_at or new.status is distinct from old.status
    or new.role is distinct from old.role or new.display_name is distinct from old.display_name
  ) then
    perform app.fail('PT422', '삭제된 사용자는 바꿀 수 없습니다.');
  end if;
  return new;
end $$;

create trigger profiles_deleted_guard before update on public.profiles
for each row execute function app.trg_profiles_deleted_guard();

-- service_role(Edge Function) 전용. 관리자 확인, 자기 자신·마지막 관리자 금지, 접근 즉시 차단, 담당 정리.
-- 이미 삭제 표시된 대상이면 같은 결과를 돌려준다(Auth 삭제 재시도용).
create function public.admin_begin_delete_user(p_actor uuid, p_target uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_reason text := app.require_reason(p_reason);
  v public.profiles;
  v_name text;
  v_issues int := 0;
  v_docs int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('admins'));
  if not app.is_admin(p_actor) then perform app.fail('PT403', '관리자만 사용자를 삭제할 수 있습니다.'); end if;
  if p_target = p_actor then perform app.fail('PT422', '자기 자신은 삭제할 수 없습니다.'); end if;
  select * into v from public.profiles where id = p_target for update;
  if not found then perform app.fail('PT404', '사용자를 찾을 수 없습니다.'); end if;
  if v.deleted_at is not null then
    return jsonb_build_object('user_id', p_target, 'already', true);
  end if;
  if v.role = 'admin' and v.status = 'active'
     and (select count(*) from public.profiles where role = 'admin' and status = 'active' and deleted_at is null) <= 1 then
    perform app.fail('PT422', '마지막 관리자는 삭제할 수 없습니다.');
  end if;
  v_name := '삭제된 사용자 ' || substr(replace(p_target::text, '-', ''), 1, 6);
  update public.profiles
    set status = 'disabled', deleted_at = now(), display_name = v_name, must_change_password = false
    where id = p_target;
  -- 열린 이슈 담당 해제, 감시 해제, 기획서 담당 해제, 편집 임대 해제
  with u as (
    update public.issues set assignee_id = null, version = version + 1, updated_at = now()
    where assignee_id = p_target and deleted_at is null and status not in ('done', 'canceled')
    returning 1
  ) select count(*) into v_issues from u;
  delete from public.issue_watchers where user_id = p_target;
  with u as (update public.documents set assignee_id = null where assignee_id = p_target returning 1)
    select count(*) into v_docs from u;
  delete from public.edit_leases where user_id = p_target;
  update app.password_resets set state = 'failed', done_at = now() where user_id = p_target and state in ('pending', 'applied');
  perform app.log(p_actor, 'profile', p_target::text, 'delete_user', format('사용자 삭제: %s', v.display_name), v_reason,
    null, null, jsonb_build_object('stage', 'begin', 'before', jsonb_build_object('display_name', v.display_name,
      'role', v.role, 'status', v.status), 'unassigned_issues', v_issues, 'unassigned_docs', v_docs));
  return jsonb_build_object('user_id', p_target, 'already', false);
end $$;

create function public.admin_complete_delete_user(p_actor uuid, p_target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_admin(p_actor) then perform app.fail('PT403', '관리자만 사용자를 삭제할 수 있습니다.'); end if;
  if not exists (select 1 from public.profiles where id = p_target and deleted_at is not null) then
    perform app.fail('PT409', '삭제를 시작하지 않은 사용자입니다.');
  end if;
  perform app.log(p_actor, 'profile', p_target::text, 'delete_user', '사용자 Auth 계정 삭제 완료', null, null, null,
    jsonb_build_object('stage', 'complete'));
end $$;

-- ── 기획서 담당자·마감일 ─────────────────────────────────────
alter table public.documents
  add column assignee_id uuid references public.profiles (id),
  add column due_date date;
create index documents_assignee_idx on public.documents (assignee_id) where deleted_at is null;
create index documents_due_idx on public.documents (due_date) where due_date is not null and deleted_at is null;

-- p = {id, assignee_id?, due_date?}: 들어온 키만 바꾼다. editor 이상(사람).
create function public.update_document_meta_v2(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_id bigint;
  d public.documents;
  v_assignee uuid;
  v_due date;
  v_aud uuid[] := '{}';
begin
  if p is null or jsonb_typeof(p) <> 'object' or not (p ? 'id') then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  if exists (select 1 from jsonb_object_keys(p) k where k not in ('id', 'assignee_id', 'due_date')) then
    perform app.fail('PT403', '바꿀 수 없는 항목이 있습니다.');
  end if;
  v_id := (p->>'id')::bigint;
  d := app.lock_document(v_id);
  v_assignee := case when p ? 'assignee_id' then nullif(p->>'assignee_id', '')::uuid else d.assignee_id end;
  v_due := case when p ? 'due_date' then nullif(p->>'due_date', '')::date else d.due_date end;
  if v_assignee is not null and v_assignee is distinct from d.assignee_id and not exists (
    select 1 from public.profiles where id = v_assignee and status = 'active' and not is_ai and deleted_at is null
  ) then
    perform app.fail('PT422', '담당자는 활성 상태의 사람 계정만 지정할 수 있습니다.');
  end if;
  if v_assignee is not distinct from d.assignee_id and v_due is not distinct from d.due_date then
    return;
  end if;
  update public.documents set assignee_id = v_assignee, due_date = v_due where id = v_id;
  if v_assignee is not null and v_assignee is distinct from d.assignee_id then
    v_aud := array[v_assignee];
  end if;
  perform app.log(v_actor, 'document', v_id::text, 'set_doc_plan',
    case when v_assignee is distinct from d.assignee_id
      then format('기획서 담당자 지정: %s', d.title) else format('기획서 마감일 변경: %s', d.title) end,
    null, null, v_id, jsonb_build_object(
      'before', jsonb_build_object('assignee_id', d.assignee_id, 'due_date', d.due_date),
      'after', jsonb_build_object('assignee_id', v_assignee, 'due_date', v_due),
      'audience', to_jsonb(array(select x from unnest(v_aud) x where x is distinct from v_actor))));
end $$;

create or replace view public.v_documents with (security_invoker = true) as
select
  d.id, d.parent_id, d.sort_order, d.discipline, d.title, d.head_rev_no, d.head_rev_id,
  d.latest_published_rev_id, d.deleted_at, d.created_at, d.created_by, d.updated_at, d.updated_by,
  lp.version_no as latest_version_no,
  lp.rev_no as latest_published_rev_no,
  lp.published_at as latest_published_at,
  case
    when d.latest_published_rev_id is null then 'draft'
    when d.latest_published_rev_id = d.head_rev_id then 'published'
    else 'published_with_changes'
  end as publish_state,
  cp.display_name as created_by_name,
  up.display_name as updated_by_name,
  d.kind, hd.ai_delegator, hd.ai_delegator is not null as is_ai_author, lp.title as latest_published_title,
  d.assignee_id, ap.display_name as assignee_name, d.due_date
from public.documents d
left join public.doc_revisions lp on lp.id = d.latest_published_rev_id
left join public.doc_revisions hd on hd.id = d.head_rev_id
left join public.profiles cp on cp.id = d.created_by
left join public.profiles up on up.id = d.updated_by
left join public.profiles ap on ap.id = d.assignee_id;

-- ── 빌드(스프린트) 시작일 ─────────────────────────────────────
alter table public.builds add column start_date date;
alter table public.builds add constraint builds_period_check
  check (start_date is null or target_date is null or start_date <= target_date) not valid;

-- p = {id, title?, description?, start_date?, target_date?}: 들어온 키만 바꾼다. 기존 update_build 규칙(동결·관리자) 유지.
create function public.update_build_v2(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_id bigint;
  b public.builds;
  v_start date;
  v_target date;
begin
  if p is null or jsonb_typeof(p) <> 'object' or not (p ? 'id') then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  if exists (select 1 from jsonb_object_keys(p) k where k not in ('id', 'title', 'description', 'start_date', 'target_date')) then
    perform app.fail('PT403', '바꿀 수 없는 항목이 있습니다.');
  end if;
  v_id := (p->>'id')::bigint;
  b := app.lock_build_for_write(v_id, v_actor);
  v_start := case when p ? 'start_date' then nullif(p->>'start_date', '')::date else b.start_date end;
  v_target := case when p ? 'target_date' then nullif(p->>'target_date', '')::date else b.target_date end;
  if v_start is not null and v_target is not null and v_start > v_target then
    perform app.fail('PT422', '시작일은 목표일보다 늦을 수 없습니다.');
  end if;
  if p ? 'title' and char_length(coalesce(p->>'title', '')) > 80 then
    perform app.fail('PT422', '빌드 제목은 80자 이하로 입력하세요.');
  end if;
  update public.builds set
    title = case when p ? 'title' then nullif(btrim(coalesce(p->>'title', '')), '') else title end,
    description = case when p ? 'description' then coalesce(p->>'description', '') else description end,
    start_date = v_start, target_date = v_target, updated_at = now(), updated_by = v_actor
  where id = v_id;
  perform app.log(v_actor, 'build', v_id::text, 'update', format('빌드 %s 정보 변경', b.name), null, v_id, null,
    jsonb_build_object('before', jsonb_build_object('title', b.title, 'start_date', b.start_date, 'target_date', b.target_date),
      'after', jsonb_build_object('start_date', v_start, 'target_date', v_target)));
end $$;

-- ── 캘린더 일정 ───────────────────────────────────────────────
create table public.calendar_events (
  id bigint generated always as identity primary key,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  description text not null default '' check (char_length(description) <= 4000),
  start_date date not null,
  end_date date not null,
  color text not null default 'teal' check (color in ('teal', 'blue', 'violet', 'amber', 'rose', 'gray')),
  build_id bigint references public.builds (id) on delete set null,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles (id),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  check (start_date <= end_date),
  check (end_date - start_date <= 366)
);
create index calendar_events_range_idx on public.calendar_events (start_date, end_date);

alter table public.calendar_events enable row level security;
create policy members_read on public.calendar_events for select to authenticated using ((select app.is_member()));
grant select on public.calendar_events to authenticated;

create function app.calendar_event_input(p jsonb, e public.calendar_events) returns public.calendar_events
language plpgsql stable set search_path = '' as $$
declare
  r public.calendar_events := e;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  if exists (select 1 from jsonb_object_keys(p) k where k not in ('id', 'title', 'description', 'start_date', 'end_date', 'color', 'build_id')) then
    perform app.fail('PT403', '바꿀 수 없는 항목이 있습니다.');
  end if;
  r.description := coalesce(r.description, '');
  r.color := coalesce(r.color, 'teal');
  if p ? 'title' then r.title := btrim(coalesce(p->>'title', '')); end if;
  if p ? 'description' then r.description := coalesce(p->>'description', ''); end if;
  if p ? 'start_date' then r.start_date := (p->>'start_date')::date; end if;
  if p ? 'end_date' then r.end_date := nullif(p->>'end_date', '')::date; end if;
  if p ? 'color' then r.color := coalesce(nullif(p->>'color', ''), 'teal'); end if;
  if p ? 'build_id' then r.build_id := nullif(p->>'build_id', '')::bigint; end if;
  r.end_date := coalesce(r.end_date, r.start_date);
  if r.title is null or char_length(r.title) not between 1 and 200 then
    perform app.fail('PT422', '일정 제목은 1~200자로 입력하세요.');
  end if;
  if r.start_date is null then perform app.fail('PT422', '시작일을 입력하세요.'); end if;
  if r.end_date < r.start_date then perform app.fail('PT422', '종료일은 시작일보다 빠를 수 없습니다.'); end if;
  if r.end_date - r.start_date > 366 then perform app.fail('PT422', '일정은 1년을 넘을 수 없습니다.'); end if;
  if r.build_id is not null and not exists (select 1 from public.builds where id = r.build_id) then
    perform app.fail('PT404', '빌드를 찾을 수 없습니다.');
  end if;
  return r;
exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
  perform app.fail('PT422', '날짜 형식이 올바르지 않습니다.');
  return null;
end $$;

-- 사람 멤버(뷰어 포함)는 일정을 만들 수 있다. 수정·삭제는 만든 사람, editor 이상.
create function public.create_calendar_event(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  r public.calendar_events;
  v_id bigint;
begin
  if (select count(*) from public.calendar_events where created_by = v_actor and created_at > now() - interval '1 day') >= 200 then
    perform app.fail('PT429', '하루에 만들 수 있는 일정 수를 넘었습니다.');
  end if;
  if (select count(*) from public.calendar_events) >= 20000 then
    perform app.fail('PT429', '일정이 너무 많습니다. 지난 일정을 정리하세요.');
  end if;
  r := app.calendar_event_input(p, null::public.calendar_events);
  insert into public.calendar_events (title, description, start_date, end_date, color, build_id, created_by, updated_by)
    values (r.title, r.description, r.start_date, r.end_date, r.color, r.build_id, v_actor, v_actor)
    returning id into v_id;
  perform app.log(v_actor, 'calendar', v_id::text, 'create', format('일정 추가: %s', r.title), null, r.build_id, null,
    jsonb_build_object('start_date', r.start_date, 'end_date', r.end_date));
  return v_id;
end $$;

create function app.lock_calendar_event_for_write(p_id bigint, p_actor uuid) returns public.calendar_events
language plpgsql security definer set search_path = '' as $$
declare
  e public.calendar_events;
begin
  select * into e from public.calendar_events where id = p_id for update;
  if not found then perform app.fail('PT404', '일정을 찾을 수 없습니다.'); end if;
  if e.created_by <> p_actor and app.role_rank(app.my_role()) < app.role_rank('editor') then
    perform app.fail('PT403', '본인이 만든 일정만 바꿀 수 있습니다.');
  end if;
  return e;
end $$;

create function public.update_calendar_event(p_id bigint, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  e public.calendar_events := app.lock_calendar_event_for_write(p_id, v_actor);
  r public.calendar_events;
begin
  r := app.calendar_event_input(p - 'id', e);
  update public.calendar_events set title = r.title, description = r.description, start_date = r.start_date,
    end_date = r.end_date, color = r.color, build_id = r.build_id, updated_at = now(), updated_by = v_actor
  where id = p_id;
  perform app.log(v_actor, 'calendar', p_id::text, 'update', format('일정 변경: %s', r.title), null, r.build_id, null,
    jsonb_build_object('before', jsonb_build_object('title', e.title, 'start_date', e.start_date, 'end_date', e.end_date),
      'after', jsonb_build_object('title', r.title, 'start_date', r.start_date, 'end_date', r.end_date)));
end $$;

create function public.delete_calendar_event(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  e public.calendar_events := app.lock_calendar_event_for_write(p_id, v_actor);
begin
  delete from public.calendar_events where id = p_id;
  perform app.log(v_actor, 'calendar', p_id::text, 'delete', format('일정 삭제: %s', e.title), null, e.build_id, null,
    jsonb_build_object('before', jsonb_build_object('title', e.title, 'start_date', e.start_date, 'end_date', e.end_date)));
end $$;

-- 기간 안의 날짜 있는 항목: 직접 일정, 기획서 마감, 빌드 기간(시작일이 없으면 만든 날부터), 이슈 마감. 최대 190일.
create function public.get_calendar(p_from date, p_to date) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_out jsonb;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 190 then
    raise exception using errcode = 'PT422', message = '조회 기간이 올바르지 않습니다(최대 190일).';
  end if;
  if not app.is_member() then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(x order by x->>'start', x->>'kind', (x->>'id')::bigint), '[]'::jsonb) into v_out from (
    select jsonb_build_object('kind', 'event', 'id', e.id, 'title', e.title, 'start', e.start_date, 'end', e.end_date,
      'color', e.color, 'description', e.description, 'build_id', e.build_id, 'created_by', e.created_by,
      'created_by_name', p.display_name) as x
    from public.calendar_events e left join public.profiles p on p.id = e.created_by
    where e.start_date <= p_to and e.end_date >= p_from
    union all
    select jsonb_build_object('kind', 'doc_due', 'id', d.id, 'title', d.title, 'start', d.due_date, 'end', d.due_date,
      'assignee_id', d.assignee_id, 'assignee_name', ap.display_name)
    from public.documents d left join public.profiles ap on ap.id = d.assignee_id
    where d.deleted_at is null and d.due_date between p_from and p_to
    union all
    select jsonb_build_object('kind', 'build', 'id', b.id, 'title', 'Build ' || b.name || coalesce(' · ' || b.title, ''),
      'start', coalesce(b.start_date, least(b.created_at::date, b.target_date)), 'end', b.target_date, 'status', b.status,
      'has_start', b.start_date is not null)
    from public.builds b
    where b.target_date is not null and b.status <> 'archived'
      and coalesce(b.start_date, least(b.created_at::date, b.target_date)) <= p_to and b.target_date >= p_from
    union all
    select jsonb_build_object('kind', 'issue_due', 'id', i.id, 'title', 'ISSUE-' || i.id || ' ' || i.title,
      'start', i.due_date, 'end', i.due_date, 'status', i.status, 'assignee_id', i.assignee_id,
      'assignee_name', ap.display_name)
    from public.issues i left join public.profiles ap on ap.id = i.assignee_id
    where i.deleted_at is null and i.due_date between p_from and p_to
  ) s;
  return v_out;
end $$;

-- ── 권한 ─────────────────────────────────────────────────────
revoke execute on function public.admin_begin_delete_user(uuid, uuid, text), public.admin_complete_delete_user(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.admin_begin_delete_user(uuid, uuid, text), public.admin_complete_delete_user(uuid, uuid)
  to service_role;
revoke execute on function public.update_document_meta_v2(jsonb), public.update_build_v2(jsonb),
  public.create_calendar_event(jsonb), public.update_calendar_event(bigint, jsonb), public.delete_calendar_event(bigint),
  public.get_calendar(date, date) from public, anon;
grant execute on function public.update_document_meta_v2(jsonb), public.update_build_v2(jsonb),
  public.create_calendar_event(jsonb), public.update_calendar_event(bigint, jsonb), public.delete_calendar_event(bigint),
  public.get_calendar(date, date) to authenticated;
revoke execute on function app.trg_profiles_deleted_guard(), app.calendar_event_input(jsonb, public.calendar_events),
  app.lock_calendar_event_for_write(bigint, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
