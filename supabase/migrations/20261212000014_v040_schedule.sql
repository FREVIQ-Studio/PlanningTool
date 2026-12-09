-- v0.4.0: 일정 — 이슈 선행/후행 관계(순환 검사), 막힌 이슈 표시, 캘린더 필터용 직군·빌드 정보.
-- v_issues는 기존 열 뒤에 open_blocker_count만 더한다. get_calendar는 시그니처 그대로, 항목에 키만 더한다.

create table public.issue_dependencies (
  blocker_id bigint not null references public.issues(id),
  blocked_id bigint not null references public.issues(id),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index issue_dependencies_blocked on public.issue_dependencies (blocked_id);
alter table public.issue_dependencies enable row level security;
create policy members_read on public.issue_dependencies for select to authenticated using ((select app.is_member()));
revoke all on public.issue_dependencies from public, anon, authenticated;
grant select on public.issue_dependencies to authenticated;

create or replace view public.v_issue_dependencies with (security_invoker = true) as
select dep.blocker_id, dep.blocked_id, dep.created_at, dep.created_by,
  a.title as blocker_title, a.status as blocker_status, a.due_date as blocker_due_date, a.deleted_at is not null as blocker_deleted,
  b.title as blocked_title, b.status as blocked_status, b.due_date as blocked_due_date, b.deleted_at is not null as blocked_deleted
from public.issue_dependencies dep
join public.issues a on a.id = dep.blocker_id
join public.issues b on b.id = dep.blocked_id;
grant select on public.v_issue_dependencies to authenticated;

create or replace view public.v_issues with (security_invoker = true) as
select
  i.id, i.title, i.description, i.type, i.status, i.priority,
  i.assignee_id, i.reporter_id, i.discipline, i.build_id, i.item_id,
  i.due_date, i.labels, i.sort_key::text as sort_key, i.version, i.closed_at,
  i.external_url, i.external_key, i.created_at, i.created_by, i.updated_at, i.updated_by, i.deleted_at,
  ap.display_name as assignee_name,
  ap.status as assignee_status,
  rp.display_name as reporter_name,
  b.name as build_name,
  b.status as build_status,
  bi.title as item_title,
  bi.document_id as item_document_id,
  bi.pinned_revision_id as item_pinned_revision_id,
  pr.version_no as item_pinned_version_no,
  (select count(*)::int from public.issue_watchers w where w.issue_id = i.id) as watcher_count,
  exists(select 1 from public.issue_watchers w where w.issue_id = i.id and w.user_id = auth.uid()) as is_watching,
  (select count(*)::int from public.issue_spec_links l where l.issue_id = i.id) as spec_link_count,
  (select count(*)::int from public.issue_dependencies dep join public.issues bl on bl.id = dep.blocker_id
    where dep.blocked_id = i.id and bl.deleted_at is null and bl.status not in ('done', 'canceled')) as open_blocker_count
from public.issues i
left join public.profiles ap on ap.id = i.assignee_id
left join public.profiles rp on rp.id = i.reporter_id
left join public.builds b on b.id = i.build_id
left join public.build_items bi on bi.id = i.item_id
left join public.doc_revisions pr on pr.id = bi.pinned_revision_id;

-- 편집자 이상 또는 뒤 이슈(blocked)의 담당자·보고자가 선행 관계를 바꾼다.
create function app.check_dependency_access(p_blocker bigint, p_blocked bigint, p_actor uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_blocker is null or p_blocked is null or p_blocker = p_blocked then
    perform app.fail('PT422', '서로 다른 두 이슈를 고르세요.');
  end if;
  perform pg_advisory_xact_lock(hashtext('issue_dependencies'));
  perform 1 from public.issues where id in (p_blocker, p_blocked) order by id for update;
  if (select count(*) from public.issues where id in (p_blocker, p_blocked) and deleted_at is null) <> 2 then
    perform app.fail('PT404', '이슈를 찾을 수 없습니다.');
  end if;
  if app.my_role() not in ('editor', 'admin') and not exists (
    select 1 from public.issues where id = p_blocked and p_actor in (assignee_id, reporter_id)) then
    perform app.fail('PT403', '선행 관계를 바꿀 권한이 없습니다.');
  end if;
end $$;

create function public.add_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
begin
  perform app.check_dependency_access(p_blocker_id, p_blocked_id, v_actor);
  if exists (select 1 from public.issue_dependencies where blocker_id = p_blocker_id and blocked_id = p_blocked_id) then return; end if;
  -- 순환: 뒤 이슈에서 이미 앞 이슈로 이어지면 거부
  if exists (
    with recursive reach(id) as (
      select p_blocked_id
      union
      select d.blocked_id from public.issue_dependencies d join reach r on d.blocker_id = r.id
    ) select 1 from reach where id = p_blocker_id
  ) then
    perform app.fail('PT422', '순환 관계가 됩니다. 이미 뒤 이슈가 앞 이슈를 막고 있습니다.');
  end if;
  if (select count(*) from public.issue_dependencies where blocked_id = p_blocked_id) >= 20 then
    perform app.fail('PT422', '선행 이슈는 20개까지 연결할 수 있습니다.');
  end if;
  insert into public.issue_dependencies (blocker_id, blocked_id, created_by) values (p_blocker_id, p_blocked_id, v_actor);
  perform app.log(v_actor, 'issue', p_blocked_id::text, 'issue_dependency',
    format('ISSUE-%s 선행: ISSUE-%s', p_blocked_id, p_blocker_id), null,
    (select build_id from public.issues where id = p_blocked_id), null,
    jsonb_build_object('blocker_id', p_blocker_id, 'blocked_id', p_blocked_id, 'op', 'add',
      'audience', to_jsonb(app.issue_audience(p_blocked_id))));
end $$;

create function public.remove_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
begin
  perform app.check_dependency_access(p_blocker_id, p_blocked_id, v_actor);
  delete from public.issue_dependencies where blocker_id = p_blocker_id and blocked_id = p_blocked_id;
  if not found then return; end if;
  perform app.log(v_actor, 'issue', p_blocked_id::text, 'issue_dependency',
    format('ISSUE-%s 선행 해제: ISSUE-%s', p_blocked_id, p_blocker_id), null,
    (select build_id from public.issues where id = p_blocked_id), null,
    jsonb_build_object('blocker_id', p_blocker_id, 'blocked_id', p_blocked_id, 'op', 'remove',
      'audience', to_jsonb(app.issue_audience(p_blocked_id))));
end $$;

-- 캘린더: 기획서 마감·이슈 마감에 직군·빌드·막힘 정보를 더한다(키 추가만).
create or replace function public.get_calendar(p_from date, p_to date) returns jsonb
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
      'assignee_id', d.assignee_id, 'assignee_name', ap.display_name, 'discipline', d.discipline,
      'build_ids', coalesce((select jsonb_agg(distinct bi.build_id) from public.build_items bi
        where bi.document_id = d.id and bi.build_id is not null), '[]'::jsonb))
    from public.documents d left join public.profiles ap on ap.id = d.assignee_id
    where d.deleted_at is null and d.due_date between p_from and p_to
    union all
    select jsonb_build_object('kind', 'build', 'id', b.id, 'title', 'Build ' || b.name || coalesce(' · ' || b.title, ''),
      'start', coalesce(b.start_date, least(b.created_at::date, b.target_date)), 'end', b.target_date, 'status', b.status,
      'has_start', b.start_date is not null, 'build_id', b.id)
    from public.builds b
    where b.target_date is not null and b.status <> 'archived'
      and coalesce(b.start_date, least(b.created_at::date, b.target_date)) <= p_to and b.target_date >= p_from
    union all
    select jsonb_build_object('kind', 'issue_due', 'id', i.id, 'title', 'ISSUE-' || i.id || ' ' || i.title,
      'start', i.due_date, 'end', i.due_date, 'status', i.status, 'assignee_id', i.assignee_id,
      'assignee_name', ap.display_name, 'discipline', i.discipline, 'build_id', i.build_id,
      'blocked', exists (select 1 from public.issue_dependencies dep join public.issues bl on bl.id = dep.blocker_id
        where dep.blocked_id = i.id and bl.deleted_at is null and bl.status not in ('done', 'canceled')))
    from public.issues i left join public.profiles ap on ap.id = i.assignee_id
    where i.deleted_at is null and i.due_date between p_from and p_to
  ) s;
  return v_out;
end $$;

revoke all on function app.check_dependency_access(bigint, bigint, uuid) from public, anon, authenticated;
revoke all on function public.add_issue_dependency(bigint, bigint), public.remove_issue_dependency(bigint, bigint) from public, anon;
grant execute on function public.add_issue_dependency(bigint, bigint), public.remove_issue_dependency(bigint, bigint) to authenticated;

notify pgrst, 'reload schema';
