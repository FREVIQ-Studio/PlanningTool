-- DESIGN-v2 7장: 작업 관리(이슈), 빌드 훅 본문, close_build_v2 (레인 B)

-- 복합 FK (revision_id, document_id)를 위한 유니크 제약
do $$ begin
  if not exists (
    select 1 from pg_constraint where conname = 'doc_revisions_id_document_id_key'
  ) then
    alter table public.doc_revisions add constraint doc_revisions_id_document_id_key unique (id, document_id);
  end if;
end $$;

-- ── 테이블 ──────────────────────────────────────────────────
create table public.issues (
  id bigint generated always as identity primary key,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  description text not null default '' check (octet_length(description) <= 16384),
  type text not null default 'task' check (type in ('task', 'bug', 'request')),
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'review', 'done', 'canceled')),
  priority text not null default 'p2' check (priority in ('p0', 'p1', 'p2', 'p3')),
  assignee_id uuid references public.profiles(id),
  reporter_id uuid not null references public.profiles(id),
  discipline text check (discipline is null or discipline in ('dev', 'art3d', 'common')),
  build_id bigint references public.builds(id),
  item_id bigint references public.build_items(id) on delete set null,
  due_date date,
  labels text[] not null default '{}',
  sort_key numeric(30, 10) not null default 1000,
  version int not null default 1 check (version > 0),
  closed_at timestamptz,
  external_url text check (external_url is null or (char_length(external_url) <= 500 and external_url ~ '^https://')),
  external_key text check (external_key is null or char_length(btrim(external_key)) between 1 and 40),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  updated_by uuid not null references public.profiles(id),
  deleted_at timestamptz,
  constraint issues_backlog_no_item check (build_id is not null or item_id is null)
);

create index issues_build_status_sort on public.issues (build_id, status, sort_key, id) where deleted_at is null;
create index issues_assignee on public.issues (assignee_id, status) where deleted_at is null;
create index issues_item on public.issues (item_id) where deleted_at is null and item_id is not null;
create index issues_labels on public.issues using gin (labels);

create table public.issue_spec_links (
  issue_id bigint not null references public.issues(id) on delete cascade,
  document_id bigint not null references public.documents(id),
  revision_id bigint not null,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id),
  primary key (issue_id, document_id),
  foreign key (revision_id, document_id) references public.doc_revisions(id, document_id)
);

create index issue_spec_links_doc on public.issue_spec_links (document_id);

create table public.issue_watchers (
  issue_id bigint not null references public.issues(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key (issue_id, user_id)
);

-- RLS & 읽기 권한
alter table public.issues enable row level security;
alter table public.issue_spec_links enable row level security;
alter table public.issue_watchers enable row level security;

create policy members_read on public.issues for select to authenticated using ((select app.is_member()));
create policy members_read on public.issue_spec_links for select to authenticated using ((select app.is_member()));
create policy members_read on public.issue_watchers for select to authenticated using ((select app.is_member()));

grant select on public.issues, public.issue_spec_links, public.issue_watchers to authenticated;

-- ── 트리거 ──────────────────────────────────────────────────
create trigger issues_frozen_guard
  before insert or update or delete on public.issues
  for each row execute function app.trg_frozen_build_guard();

create function app.trg_issues_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_labels text[];
  v_item_build bigint;
begin
  -- 라벨 정규화: 공백 제거, 소문자, 중복 제거, 최대 10개, 각 30자 이하
  if new.labels is null then
    new.labels := '{}';
  else
    select coalesce(array_agg(distinct val order by val), '{}') into v_labels
    from (
      select lower(btrim(x)) as val
      from unnest(new.labels) as x
      where btrim(coalesce(x, '')) <> ''
    ) s;
    if cardinality(v_labels) > 10 then
      perform app.fail('PT422', '라벨은 최대 10개까지 지정할 수 있습니다.');
    end if;
    if exists (select 1 from unnest(v_labels) x where char_length(x) > 30) then
      perform app.fail('PT422', '라벨은 각 30자 이하로 입력하세요.');
    end if;
    new.labels := v_labels;
  end if;

  -- external_key 정리
  if new.external_key is not null then
    new.external_key := nullif(btrim(new.external_key), '');
  end if;
  if new.external_url is not null then
    new.external_url := nullif(btrim(new.external_url), '');
  end if;

  -- item_id와 build_id 일치 검사
  if new.item_id is not null then
    select build_id into v_item_build from public.build_items where id = new.item_id;
    if not found then
      perform app.fail('PT404', '연결할 항목을 찾을 수 없습니다.');
    end if;
    if v_item_build is distinct from new.build_id then
      perform app.fail('PT422', '항목이 속한 빌드와 이슈의 빌드가 일치해야 합니다.');
    end if;
  end if;

  -- 담당자는 활성 사람 계정만
  if new.assignee_id is not null and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id) then
    if not exists (
      select 1 from public.profiles
      where id = new.assignee_id and status = 'active' and not is_ai
    ) then
      perform app.fail('PT422', '담당자는 활성 상태의 사람 계정만 지정할 수 있습니다.');
    end if;
  end if;

  -- closed_at 관리
  if new.status in ('done', 'canceled') then
    if tg_op = 'INSERT' or old.status not in ('done', 'canceled') then
      new.closed_at := coalesce(new.closed_at, now());
    else
      new.closed_at := coalesce(old.closed_at, now());
    end if;
  else
    new.closed_at := null;
  end if;

  return new;
end $$;

create trigger issues_guard
  before insert or update on public.issues
  for each row execute function app.trg_issues_guard();

create function app.trg_issue_spec_published() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.doc_revisions r
    where r.id = new.revision_id and r.document_id = new.document_id and r.version_no is not null
  ) then
    perform app.fail('PT422', '확정된 리비전만 이슈에 연결할 수 있습니다.');
  end if;
  return new;
end $$;

create trigger issue_spec_links_published
  before insert or update on public.issue_spec_links
  for each row execute function app.trg_issue_spec_published();

-- ── 내부 도우미 ──────────────────────────────────────────────
create function app.issue_audience(p_issue_id bigint, p_extra uuid default null) returns uuid[]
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
  limit 50
$$;

create function app.issue_summary_json(i public.issues) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'title', i.title,
    'description_length', octet_length(i.description),
    'type', i.type,
    'status', i.status,
    'priority', i.priority,
    'assignee_id', i.assignee_id,
    'discipline', i.discipline,
    'build_id', i.build_id,
    'item_id', i.item_id,
    'due_date', i.due_date,
    'labels', to_jsonb(i.labels),
    'external_url', i.external_url,
    'external_key', i.external_key
  )
$$;

create function app.next_issue_sort_key(p_build_id bigint, p_status text) returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  v_max numeric(30, 10);
begin
  perform pg_advisory_xact_lock(hashtext('issue_col:' || coalesce(p_build_id, 0)::text || ':' || p_status));
  select max(sort_key) into v_max
  from public.issues
  where build_id is not distinct from p_build_id and status = p_status and deleted_at is null;
  return coalesce(v_max, 0) + 1000;
end $$;

create function app.lock_issue_for_write(p_id bigint, p_actor uuid) returns public.issues
language plpgsql security definer set search_path = '' as $$
declare
  v_bid bigint;
  i public.issues;
begin
  -- 잠금 순서: builds → issues
  select build_id into v_bid from public.issues where id = p_id;
  if not found then
    perform app.fail('PT404', '이슈를 찾을 수 없습니다.');
  end if;
  if v_bid is not null then
    perform app.lock_build_for_write(v_bid, p_actor);
  end if;
  select * into i from public.issues where id = p_id for update;
  if not found or i.deleted_at is not null then
    perform app.fail('PT404', '이슈를 찾을 수 없거나 삭제되었습니다.');
  end if;
  if i.build_id is distinct from v_bid then
    -- 동시 빌드 이동 발생 시 새 빌드도 잠근다
    if i.build_id is not null then
      perform app.lock_build_for_write(i.build_id, p_actor);
    end if;
  end if;
  return i;
end $$;

-- ── 0단계 훅 본문 교체 (DESIGN-v2 9.4) ──────────────────────
create or replace function app.check_comment_target(p_type text, p_id bigint) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_target bigint;
begin
  if p_type = 'revision' then
    select d.id into v_target from public.doc_revisions r join public.documents d on d.id = r.document_id
      where r.id = p_id and d.deleted_at is null for share of d;
  elsif p_type = 'item' then
    select id into v_target from public.build_items where id = p_id for share;
  elsif p_type = 'issue' then
    select id into v_target from public.issues where id = p_id and deleted_at is null for share;
  else
    perform app.fail('PT422', '댓글을 달 수 없는 대상입니다.');
  end if;
  if not found then perform app.fail('PT404', '댓글 대상을 찾을 수 없거나 삭제되었습니다.'); end if;
  return v_target;
end $$;

create or replace function app.audience_extra(p_entity_type text, p_entity_id bigint) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case
    when p_entity_type = 'issue' then app.issue_audience(p_entity_id)
    when p_entity_type = 'item' then coalesce((
      select array_agg(distinct u) from (
        select i.assignee_id as u from public.issues i where i.item_id = p_entity_id and i.deleted_at is null and i.assignee_id is not null
        union
        select w.user_id as u from public.issue_watchers w join public.issues i on i.id = w.issue_id
        where i.item_id = p_entity_id and i.deleted_at is null
      ) s limit 50
    ), '{}'::uuid[])
    else '{}'::uuid[]
  end
$$;

create or replace function app.check_build_close(p_build_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_open int;
begin
  select count(*) into v_open from public.issues
  where build_id = p_build_id and deleted_at is null and status in ('todo', 'in_progress', 'review');
  if v_open > 0 then
    perform app.fail('PT409', format('미완료 이슈 %s건이 남아 있습니다. 새 앱에서 이동 후 완료하세요.', v_open),
      jsonb_build_object('open_issues', v_open));
  end if;
end $$;

create or replace function app.check_build_delete(p_build_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.issues where build_id = p_build_id and deleted_at is null) then
    perform app.fail('PT422', '이슈가 있는 빌드는 삭제할 수 없습니다.');
  end if;
end $$;

create or replace function app.on_items_carried(p_pairs jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.actor();
  v_pair jsonb;
  v_from bigint;
  v_to bigint;
  v_dst_build bigint;
  v_iss public.issues;
  v_sort numeric(30, 10);
  v_aud uuid[];
begin
  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' then return; end if;
  for v_pair in select * from jsonb_array_elements(p_pairs) loop
    v_from := (v_pair->>'from')::bigint;
    v_to := (v_pair->>'to')::bigint;
    select build_id into v_dst_build from public.build_items where id = v_to;
    for v_iss in
      select * from public.issues
      where item_id = v_from and deleted_at is null and status in ('todo', 'in_progress', 'review')
      order by id for update
    loop
      v_sort := app.next_issue_sort_key(v_dst_build, v_iss.status);
      update public.issues
        set build_id = v_dst_build, item_id = v_to, sort_key = v_sort,
            version = version + 1, updated_at = now(), updated_by = v_actor
        where id = v_iss.id;
      v_aud := app.issue_audience(v_iss.id);
      perform app.log(v_actor, 'issue', v_iss.id::text, 'issue_build',
        format('ISSUE-%s: 항목 이관에 따라 이동', v_iss.id), null, v_dst_build, null,
        jsonb_build_object(
          'before', jsonb_build_object('build_id', v_iss.build_id, 'item_id', v_iss.item_id),
          'after', jsonb_build_object('build_id', v_dst_build, 'item_id', v_to),
          'audience', to_jsonb(v_aud)
        ));
    end loop;
  end loop;
end $$;

create or replace function app.on_item_deleting(p_item_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.actor();
  v_iss public.issues;
  v_aud uuid[];
begin
  for v_iss in
    select * from public.issues where item_id = p_item_id and deleted_at is null order by id for update
  loop
    update public.issues
      set item_id = null, version = version + 1, updated_at = now(), updated_by = v_actor
      where id = v_iss.id;
    v_aud := app.issue_audience(v_iss.id);
    perform app.log(v_actor, 'issue', v_iss.id::text, 'issue_update',
      format('ISSUE-%s: 삭제된 항목 연결 해제', v_iss.id), null, v_iss.build_id, null,
      jsonb_build_object(
        'before', jsonb_build_object('item_id', p_item_id),
        'after', jsonb_build_object('item_id', null),
        'audience', to_jsonb(v_aud)
      ));
  end loop;
end $$;

-- ── 읽기 뷰 & RPC ───────────────────────────────────────────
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
  (select count(*)::int from public.issue_spec_links l where l.issue_id = i.id) as spec_link_count
from public.issues i
left join public.profiles ap on ap.id = i.assignee_id
left join public.profiles rp on rp.id = i.reporter_id
left join public.builds b on b.id = i.build_id
left join public.build_items bi on bi.id = i.item_id
left join public.doc_revisions pr on pr.id = bi.pinned_revision_id;

create or replace view public.v_issue_spec_links with (security_invoker = true) as
select
  l.issue_id, l.document_id, l.revision_id, l.created_at, l.created_by,
  d.title as document_title, d.kind as document_kind, d.deleted_at as document_deleted_at,
  r.version_no as linked_version_no, r.rev_no as linked_rev_no, r.title as linked_title,
  lp.id as latest_published_rev_id, lp.version_no as latest_version_no,
  (lp.id is not null and lp.id <> l.revision_id) as is_outdated
from public.issue_spec_links l
join public.documents d on d.id = l.document_id
join public.doc_revisions r on r.id = l.revision_id
left join public.doc_revisions lp on lp.id = d.latest_published_rev_id;

grant select on public.v_issues, public.v_issue_spec_links to authenticated;

create function public.list_issues(
  p_filter jsonb default '{}'::jsonb,
  p_cursor jsonb default null,
  p_limit int default 100
) returns setof jsonb
language sql stable security invoker set search_path = '' as $$
  with f as (
    select
      coalesce(p_filter, '{}'::jsonb) as j,
      least(greatest(coalesce(p_limit, 100), 1), 200) as lim,
      (p_cursor->>'sort_key')::numeric(30, 10) as c_sort,
      (p_cursor->>'id')::bigint as c_id
  )
  select to_jsonb(v)
  from public.v_issues v, f
  where v.deleted_at is null
    and (
      not (f.j ? 'build_id')
      or (f.j->>'build_id' is null and v.build_id is null)
      or (f.j->>'build_id' = 'backlog' and v.build_id is null)
      or (f.j->>'build_id' ~ '^[0-9]+$' and v.build_id = (f.j->>'build_id')::bigint)
    )
    and (
      not (f.j ? 'status')
      or (jsonb_typeof(f.j->'status') = 'string' and v.status = f.j->>'status')
      or (jsonb_typeof(f.j->'status') = 'array' and v.status = any(array(select jsonb_array_elements_text(f.j->'status'))))
    )
    and (
      not (f.j ? 'assignee_id')
      or (f.j->>'assignee_id' = 'unassigned' and v.assignee_id is null)
      or (f.j->>'assignee_id' = 'me' and v.assignee_id = auth.uid())
      or (f.j->>'assignee_id' ~ '^[0-9a-f-]{36}$' and v.assignee_id = (f.j->>'assignee_id')::uuid)
    )
    and (not (f.j ? 'reporter_id') or v.reporter_id = (f.j->>'reporter_id')::uuid)
    and (not (f.j ? 'priority') or v.priority = f.j->>'priority')
    and (not (f.j ? 'type') or v.type = f.j->>'type')
    and (not (f.j ? 'discipline') or v.discipline = f.j->>'discipline')
    and (not (f.j ? 'item_id') or v.item_id = (f.j->>'item_id')::bigint)
    and (not (f.j ? 'label') or v.labels @> array[lower(btrim(f.j->>'label'))])
    and (
      not (f.j ? 'q') or btrim(coalesce(f.j->>'q', '')) = ''
      or v.title ilike app.like_pattern(btrim(f.j->>'q'))
      or ('ISSUE-' || v.id::text) ilike app.like_pattern(btrim(f.j->>'q'))
    )
    and (
      not coalesce((f.j->>'recent_closed_only')::boolean, false)
      or v.status not in ('done', 'canceled')
      or v.closed_at >= now() - interval '14 days'
    )
    and (
      f.c_id is null
      or (v.sort_key::numeric(30, 10), v.id) > (f.c_sort, f.c_id)
    )
  order by v.sort_key::numeric(30, 10) asc, v.id asc
  limit (select lim from f)
$$;

create function public.get_issue_stats(p_build_id bigint default null) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with scoped as (
    select i.*, ap.status as assignee_status
    from public.issues i
    left join public.profiles ap on ap.id = i.assignee_id
    where i.deleted_at is null
      and (p_build_id is null or i.build_id = p_build_id)
  ),
  mine as (
    select * from public.issues
    where deleted_at is null and assignee_id = auth.uid()
      and status in ('todo', 'in_progress', 'review')
  )
  select jsonb_build_object(
    'total', (select count(*)::int from scoped),
    'by_status', jsonb_build_object(
      'todo', (select count(*)::int from scoped where status = 'todo'),
      'in_progress', (select count(*)::int from scoped where status = 'in_progress'),
      'review', (select count(*)::int from scoped where status = 'review'),
      'done', (select count(*)::int from scoped where status = 'done'),
      'canceled', (select count(*)::int from scoped where status = 'canceled')
    ),
    'overdue', (select count(*)::int from scoped where status in ('todo', 'in_progress', 'review') and due_date < current_date),
    'my_open', (select count(*)::int from mine),
    'my_overdue', (select count(*)::int from mine where due_date < current_date),
    'unassigned_open', (select count(*)::int from scoped where status in ('todo', 'in_progress', 'review') and assignee_id is null),
    'disabled_assignee_open', (select count(*)::int from public.issues i join public.profiles p on p.id = i.assignee_id
      where i.deleted_at is null and i.status in ('todo', 'in_progress', 'review') and p.status <> 'active'),
    'completion_pct', case
      when (select count(*) from scoped where status <> 'canceled') = 0 then 0
      else round(((select count(*) from scoped where status = 'done')::numeric * 100) /
        (select count(*) from scoped where status <> 'canceled'))::int
    end
  ) where app.is_member()
$$;

-- ── 쓰기 RPC ────────────────────────────────────────────────
create function public.create_issue(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_role text := app.my_role();
  v_title text := app.clean_title(p->>'title');
  v_desc text := coalesce(p->>'description', '');
  v_type text := coalesce(nullif(p->>'type', ''), 'task');
  v_prio text := coalesce(nullif(p->>'priority', ''), 'p2');
  v_assignee uuid := (p->>'assignee_id')::uuid;
  v_disc text := nullif(p->>'discipline', '');
  v_build_id bigint := (p->>'build_id')::bigint;
  v_item_id bigint := (p->>'item_id')::bigint;
  v_due date := (p->>'due_date')::date;
  v_labels text[] := coalesce(array(select jsonb_array_elements_text(coalesce(p->'labels', '[]'::jsonb))), '{}');
  v_ext_url text := nullif(btrim(coalesce(p->>'external_url', '')), '');
  v_ext_key text := nullif(btrim(coalesce(p->>'external_key', '')), '');
  v_sort numeric(30, 10);
  v_id bigint;
  v_iss public.issues;
  v_aud uuid[];
begin
  if app.refresh_usage() in ('limit', 'danger') and not app.is_admin(v_actor) then
    perform app.fail('PT507', '저장 공간 제한으로 새 이슈를 만들 수 없습니다.');
  end if;
  if (select count(*) from public.issues where deleted_at is null) >= 10000 then
    perform app.fail('PT507', '이슈 상한(10,000건)에 도달했습니다.');
  end if;

  -- viewer는 백로그 또는 지정 항목 아래만 생성 가능 (DESIGN-v2 7.4)
  if v_role = 'viewer' then
    if v_build_id is not null and v_item_id is null then
      perform app.fail('PT403', '뷰어는 백로그 또는 항목 아래에만 이슈를 만들 수 있습니다.');
    end if;
    if v_assignee is not null and v_assignee <> v_actor then
      perform app.fail('PT403', '뷰어는 다른 사람에게 이슈를 배정할 수 없습니다.');
    end if;
  end if;

  if v_item_id is not null and v_build_id is null then
    select build_id into v_build_id from public.build_items where id = v_item_id;
  end if;
  if v_build_id is not null then
    perform app.lock_build_for_write(v_build_id, v_actor);
  end if;

  v_sort := app.next_issue_sort_key(v_build_id, 'todo');
  insert into public.issues (
    title, description, type, status, priority, assignee_id, reporter_id,
    discipline, build_id, item_id, due_date, labels, sort_key,
    external_url, external_key, created_by, updated_by
  ) values (
    v_title, v_desc, v_type, 'todo', v_prio, v_assignee, v_actor,
    v_disc, v_build_id, v_item_id, v_due, v_labels, v_sort,
    v_ext_url, v_ext_key, v_actor, v_actor
  ) returning * into v_iss;
  v_id := v_iss.id;

  v_aud := app.issue_audience(v_id);
  perform app.log(v_actor, 'issue', v_id::text, 'issue_create',
    format('ISSUE-%s 생성: %s', v_id, v_title), null, v_build_id, null,
    jsonb_build_object('before', null, 'after', app.issue_summary_json(v_iss), 'audience', to_jsonb(v_aud)));
  return v_id;
end $$;

create function public.update_issue(
  p_id bigint, p_expected_version int, p_patch jsonb, p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_role text := app.my_role();
  i public.issues := app.lock_issue_for_write(p_id, v_actor);
  v_after public.issues;
  v_key text;
  v_allowed text[];
  v_is_owner boolean := (v_actor = i.assignee_id or v_actor = i.reporter_id);
  v_new_assignee uuid := i.assignee_id;
  v_aud uuid[];
begin
  if i.version is distinct from p_expected_version then
    perform app.fail('PT409', '다른 사람이 이슈를 먼저 수정했습니다. 새로 고침 후 다시 시도하세요.',
      jsonb_build_object('version', i.version));
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    perform app.fail('PT422', '수정할 항목이 올바르지 않습니다.');
  end if;

  if v_role in ('admin', 'editor') then
    v_allowed := array['title','description','type','priority','assignee_id','discipline','due_date','labels','external_url','external_key'];
  elsif v_is_owner then
    v_allowed := array['title','description','type','priority','assignee_id','labels','due_date','external_url','external_key'];
  else
    v_allowed := array['assignee_id'];
  end if;

  for v_key in select jsonb_object_keys(p_patch) loop
    if not (v_key = any(v_allowed)) then
      perform app.fail('PT403', format('이슈 필드(%s)를 수정할 권한이 없습니다.', v_key));
    end if;
  end loop;

  if p_patch ? 'assignee_id' then
    v_new_assignee := (p_patch->>'assignee_id')::uuid;
    if v_role = 'viewer' then
      -- viewer는 자기 배정 또는 자기 해제만 가능
      if v_new_assignee is not null and v_new_assignee <> v_actor then
        perform app.fail('PT403', '뷰어는 본인에게 배정하거나 해제만 할 수 있습니다.');
      end if;
      if v_new_assignee is null and i.assignee_id is distinct from v_actor then
        perform app.fail('PT403', '다른 사람의 배정은 해제할 수 없습니다.');
      end if;
      if v_new_assignee = v_actor and i.assignee_id is not null and i.assignee_id <> v_actor then
        perform app.fail('PT403', '이미 다른 사람에게 배정된 이슈입니다.');
      end if;
    end if;
  end if;

  update public.issues set
    title = case when p_patch ? 'title' then app.clean_title(p_patch->>'title') else title end,
    description = case when p_patch ? 'description' then coalesce(p_patch->>'description', '') else description end,
    type = case when p_patch ? 'type' then p_patch->>'type' else type end,
    priority = case when p_patch ? 'priority' then p_patch->>'priority' else priority end,
    assignee_id = case when p_patch ? 'assignee_id' then v_new_assignee else assignee_id end,
    discipline = case when p_patch ? 'discipline' then nullif(p_patch->>'discipline', '') else discipline end,
    due_date = case when p_patch ? 'due_date' then (p_patch->>'due_date')::date else due_date end,
    labels = case when p_patch ? 'labels' then coalesce(array(select jsonb_array_elements_text(coalesce(p_patch->'labels', '[]'::jsonb))), '{}') else labels end,
    external_url = case when p_patch ? 'external_url' then nullif(btrim(coalesce(p_patch->>'external_url', '')), '') else external_url end,
    external_key = case when p_patch ? 'external_key' then nullif(btrim(coalesce(p_patch->>'external_key', '')), '') else external_key end,
    version = version + 1,
    updated_at = now(),
    updated_by = v_actor
  where id = p_id
  returning * into v_after;

  v_aud := app.issue_audience(p_id, i.assignee_id);
  perform app.log(v_actor, 'issue', p_id::text, 'issue_update',
    format('ISSUE-%s 수정: %s', p_id, v_after.title), p_reason, v_after.build_id, null,
    jsonb_build_object(
      'before', app.issue_summary_json(i),
      'after', app.issue_summary_json(v_after),
      'audience', to_jsonb(v_aud)
    ));
  return jsonb_build_object('version', v_after.version);
end $$;

create function public.move_issue(
  p_id bigint, p_expected_version int, p_status text,
  p_after_id bigint default null, p_before_id bigint default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_role text := app.my_role();
  i public.issues := app.lock_issue_for_write(p_id, v_actor);
  v_new_status text := coalesce(p_status, i.status);
  v_new_assignee uuid := i.assignee_id;
  v_after_key numeric(30, 10);
  v_before_key numeric(30, 10);
  v_new_key numeric(30, 10);
  v_after public.issues;
  v_aud uuid[];
begin
  if i.version is distinct from p_expected_version then
    perform app.fail('PT409', '다른 사람이 이슈를 먼저 수정했습니다.', jsonb_build_object('version', i.version));
  end if;
  if v_new_status not in ('todo', 'in_progress', 'review', 'done', 'canceled') then
    perform app.fail('PT422', '올바르지 않은 이슈 상태입니다.');
  end if;

  -- 상태 전이표 검사 (DESIGN-v2 7.3)
  if v_new_status <> i.status then
    if i.status = 'todo' and v_new_status not in ('in_progress', 'done', 'canceled') then
      perform app.fail('PT422', format('상태를 %s에서 %s(으)로 바꿀 수 없습니다.', i.status, v_new_status));
    elsif i.status = 'in_progress' and v_new_status not in ('todo', 'review', 'done', 'canceled') then
      perform app.fail('PT422', format('상태를 %s에서 %s(으)로 바꿀 수 없습니다.', i.status, v_new_status));
    elsif i.status = 'review' and v_new_status not in ('in_progress', 'done', 'canceled') then
      perform app.fail('PT422', format('상태를 %s에서 %s(으)로 바꿀 수 없습니다.', i.status, v_new_status));
    elsif i.status in ('done', 'canceled') then
      if v_new_status <> 'todo' then
        perform app.fail('PT422', '완료·취소된 이슈는 할 일(todo)로만 다시 열 수 있습니다.');
      end if;
      if v_role = 'viewer' and v_actor <> i.reporter_id then
        perform app.fail('PT403', '완료·취소된 이슈는 편집자 또는 보고자만 다시 열 수 있습니다.');
      end if;
    end if;
  end if;

  -- 권한 검사 (DESIGN-v2 7.4)
  if v_role = 'viewer' then
    if v_actor = i.assignee_id or v_actor = i.reporter_id then
      null;
    elsif i.assignee_id is null then
      v_new_assignee := v_actor; -- 미배정 이슈를 자기에게 배정하면서 이동
    else
      perform app.fail('PT403', '담당·보고 이슈 또는 미배정 이슈만 상태를 바꿀 수 있습니다.');
    end if;
  end if;

  -- 열 단위 직렬화 및 중간값 계산 (DESIGN-v2 7.6)
  perform pg_advisory_xact_lock(hashtext('issue_col:' || coalesce(i.build_id, 0)::text || ':' || v_new_status));

  if p_after_id is not null then
    select sort_key into v_after_key from public.issues
    where id = p_after_id and build_id is not distinct from i.build_id and status = v_new_status and deleted_at is null and id <> p_id;
    if not found then perform app.fail('PT409', '기준 이슈(앞)의 위치가 바뀌었습니다.'); end if;
  end if;
  if p_before_id is not null then
    select sort_key into v_before_key from public.issues
    where id = p_before_id and build_id is not distinct from i.build_id and status = v_new_status and deleted_at is null and id <> p_id;
    if not found then perform app.fail('PT409', '기준 이슈(뒤)의 위치가 바뀌었습니다.'); end if;
  end if;

  if v_after_key is not null and v_before_key is not null and v_before_key <= v_after_key then
    perform app.fail('PT409', '정렬 기준이 충돌했습니다. 새로 고침 후 다시 시도하세요.');
  end if;

  if v_after_key is null and v_before_key is null then
    select coalesce(max(sort_key), 0) + 1000 into v_new_key
    from public.issues where build_id is not distinct from i.build_id and status = v_new_status and deleted_at is null and id <> p_id;
  elsif v_after_key is null then
    v_new_key := v_before_key - 1000;
  elsif v_before_key is null then
    v_new_key := v_after_key + 1000;
  else
    if (v_before_key - v_after_key) < 0.000001 then
      -- 간격이 1e-6보다 작아지면 그 열만 1000 간격으로 다시 매긴다
      with ranked as (
        select id, (row_number() over (order by sort_key asc, id asc) * 1000)::numeric(30, 10) as rk
        from public.issues
        where build_id is not distinct from i.build_id and status = v_new_status and deleted_at is null and id <> p_id
      )
      update public.issues t set sort_key = ranked.rk from ranked where t.id = ranked.id;
      select sort_key into v_after_key from public.issues where id = p_after_id;
      select sort_key into v_before_key from public.issues where id = p_before_id;
    end if;
    v_new_key := (v_after_key + v_before_key) / 2;
  end if;

  update public.issues
    set status = v_new_status, assignee_id = v_new_assignee, sort_key = v_new_key,
        version = version + 1, updated_at = now(), updated_by = v_actor
    where id = p_id
    returning * into v_after;

  v_aud := app.issue_audience(p_id, i.assignee_id);
  perform app.log(v_actor, 'issue', p_id::text, 'issue_move',
    format('ISSUE-%s 이동: %s → %s', p_id, i.status, v_new_status), null, v_after.build_id, null,
    jsonb_build_object(
      'before', jsonb_build_object('status', i.status, 'sort_key', i.sort_key::text, 'assignee_id', i.assignee_id),
      'after', jsonb_build_object('status', v_after.status, 'sort_key', v_after.sort_key::text, 'assignee_id', v_after.assignee_id),
      'audience', to_jsonb(v_aud)
    ));
  return jsonb_build_object('version', v_after.version, 'status', v_after.status, 'sort_key', v_after.sort_key::text);
end $$;

create function public.set_issue_build(
  p_id bigint, p_expected_version int, p_build_id bigint, p_item_id bigint default null, p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_old_build bigint;
  v_bid bigint;
  i public.issues;
  v_sort numeric(30, 10);
  v_after public.issues;
  v_aud uuid[];
begin
  select build_id into v_old_build from public.issues where id = p_id;
  if not found then perform app.fail('PT404', '이슈를 찾을 수 없습니다.'); end if;

  -- 빌드는 id 오름차순으로 잠근다
  for v_bid in
    select distinct x from unnest(array[v_old_build, p_build_id]) x where x is not null order by 1
  loop
    perform app.lock_build_for_write(v_bid, v_actor);
  end loop;

  select * into i from public.issues where id = p_id and deleted_at is null for update;
  if not found then perform app.fail('PT404', '이슈를 찾을 수 없거나 삭제되었습니다.'); end if;
  if i.version is distinct from p_expected_version then
    perform app.fail('PT409', '다른 사람이 이슈를 먼저 수정했습니다.', jsonb_build_object('version', i.version));
  end if;
  if p_build_id is null and p_item_id is not null then
    perform app.fail('PT422', '백로그 이슈에는 항목을 연결할 수 없습니다.');
  end if;

  v_sort := case when i.build_id is distinct from p_build_id then app.next_issue_sort_key(p_build_id, i.status) else i.sort_key end;

  update public.issues
    set build_id = p_build_id, item_id = p_item_id, sort_key = v_sort,
        version = version + 1, updated_at = now(), updated_by = v_actor
    where id = p_id
    returning * into v_after;

  v_aud := app.issue_audience(p_id);
  perform app.log(v_actor, 'issue', p_id::text, 'issue_build',
    format('ISSUE-%s 빌드 변경', p_id), p_reason, coalesce(p_build_id, i.build_id), null,
    jsonb_build_object(
      'before', jsonb_build_object('build_id', i.build_id, 'item_id', i.item_id),
      'after', jsonb_build_object('build_id', v_after.build_id, 'item_id', v_after.item_id),
      'audience', to_jsonb(v_aud)
    ));
  return jsonb_build_object('version', v_after.version, 'build_id', v_after.build_id, 'item_id', v_after.item_id);
end $$;

create function public.delete_issue(p_id bigint, p_expected_version int, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_role text := app.my_role();
  v_reason text := app.require_reason(p_reason);
  i public.issues := app.lock_issue_for_write(p_id, v_actor);
  v_aud uuid[];
begin
  if i.version is distinct from p_expected_version then
    perform app.fail('PT409', '다른 사람이 이슈를 먼저 수정했습니다.', jsonb_build_object('version', i.version));
  end if;
  if v_role = 'viewer' and not (v_actor = i.reporter_id and i.status = 'todo') then
    perform app.fail('PT403', '뷰어는 본인이 보고한 할 일(todo) 이슈만 삭제할 수 있습니다.');
  end if;

  update public.issues set deleted_at = now(), version = version + 1, updated_at = now(), updated_by = v_actor where id = p_id;
  v_aud := app.issue_audience(p_id);
  perform app.log(v_actor, 'issue', p_id::text, 'issue_delete',
    format('ISSUE-%s 삭제: %s', p_id, i.title), v_reason, i.build_id, null,
    jsonb_build_object('before', app.issue_summary_json(i), 'after', null, 'audience', to_jsonb(v_aud)));
end $$;

create function public.link_issue_spec(p_issue_id bigint, p_expected_version int, p_document_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  i public.issues := app.lock_issue_for_write(p_issue_id, v_actor);
  d public.documents;
  v_ver int;
  v_aud uuid[];
begin
  if i.version is distinct from p_expected_version then
    perform app.fail('PT409', '다른 사람이 이슈를 먼저 수정했습니다.', jsonb_build_object('version', i.version));
  end if;
  d := app.lock_document(p_document_id);
  if d.latest_published_rev_id is null then
    perform app.fail('PT422', '확정된 버전이 있는 기획서만 연결할 수 있습니다.');
  end if;
  select version_no into v_ver from public.doc_revisions where id = d.latest_published_rev_id;

  insert into public.issue_spec_links (issue_id, document_id, revision_id, created_by)
    values (p_issue_id, p_document_id, d.latest_published_rev_id, v_actor)
    on conflict (issue_id, document_id) do update set revision_id = excluded.revision_id;
  update public.issues set version = version + 1, updated_at = now(), updated_by = v_actor where id = p_issue_id;

  v_aud := app.issue_audience(p_issue_id);
  perform app.log(v_actor, 'issue', p_issue_id::text, 'issue_link_spec',
    format('ISSUE-%s에 DOC-%s v%s 연결', p_issue_id, p_document_id, v_ver), null, i.build_id, p_document_id,
    jsonb_build_object(
      'before', null,
      'after', jsonb_build_object('document_id', p_document_id, 'revision_id', d.latest_published_rev_id, 'version_no', v_ver),
      'audience', to_jsonb(v_aud)
    ));
  return jsonb_build_object('version', i.version + 1, 'revision_id', d.latest_published_rev_id, 'version_no', v_ver);
end $$;

create function public.unlink_issue_spec(p_issue_id bigint, p_expected_version int, p_document_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  i public.issues := app.lock_issue_for_write(p_issue_id, v_actor);
  v_old_rev bigint;
  v_aud uuid[];
begin
  if i.version is distinct from p_expected_version then
    perform app.fail('PT409', '다른 사람이 이슈를 먼저 수정했습니다.', jsonb_build_object('version', i.version));
  end if;
  delete from public.issue_spec_links where issue_id = p_issue_id and document_id = p_document_id returning revision_id into v_old_rev;
  if not found then
    perform app.fail('PT404', '연결된 기획서를 찾을 수 없습니다.');
  end if;
  update public.issues set version = version + 1, updated_at = now(), updated_by = v_actor where id = p_issue_id;

  v_aud := app.issue_audience(p_issue_id);
  perform app.log(v_actor, 'issue', p_issue_id::text, 'issue_unlink_spec',
    format('ISSUE-%s에서 DOC-%s 연결 해제', p_issue_id, p_document_id), null, i.build_id, p_document_id,
    jsonb_build_object(
      'before', jsonb_build_object('document_id', p_document_id, 'revision_id', v_old_rev),
      'after', null,
      'audience', to_jsonb(v_aud)
    ));
  return jsonb_build_object('version', i.version + 1);
end $$;

create function public.repin_issue_spec(p_issue_id bigint, p_expected_version int, p_document_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  i public.issues := app.lock_issue_for_write(p_issue_id, v_actor);
  d public.documents;
  v_old_rev bigint;
  v_ver int;
  v_aud uuid[];
begin
  if i.version is distinct from p_expected_version then
    perform app.fail('PT409', '다른 사람이 이슈를 먼저 수정했습니다.', jsonb_build_object('version', i.version));
  end if;
  select revision_id into v_old_rev from public.issue_spec_links where issue_id = p_issue_id and document_id = p_document_id;
  if not found then perform app.fail('PT404', '연결된 기획서를 찾을 수 없습니다.'); end if;
  d := app.lock_document(p_document_id);
  if d.latest_published_rev_id is null then
    perform app.fail('PT422', '확정된 버전이 없습니다.');
  end if;
  select version_no into v_ver from public.doc_revisions where id = d.latest_published_rev_id;

  update public.issue_spec_links set revision_id = d.latest_published_rev_id where issue_id = p_issue_id and document_id = p_document_id;
  update public.issues set version = version + 1, updated_at = now(), updated_by = v_actor where id = p_issue_id;

  v_aud := app.issue_audience(p_issue_id);
  perform app.log(v_actor, 'issue', p_issue_id::text, 'issue_repin_spec',
    format('ISSUE-%s: DOC-%s v%s(으)로 재고정', p_issue_id, p_document_id, v_ver), null, i.build_id, p_document_id,
    jsonb_build_object(
      'before', jsonb_build_object('document_id', p_document_id, 'revision_id', v_old_rev),
      'after', jsonb_build_object('document_id', p_document_id, 'revision_id', d.latest_published_rev_id, 'version_no', v_ver),
      'audience', to_jsonb(v_aud)
    ));
  return jsonb_build_object('version', i.version + 1, 'revision_id', d.latest_published_rev_id, 'version_no', v_ver);
end $$;

create function public.watch_issue(p_issue_id bigint, p_watch boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
begin
  if not exists (select 1 from public.issues where id = p_issue_id and deleted_at is null) then
    perform app.fail('PT404', '이슈를 찾을 수 없습니다.');
  end if;
  if coalesce(p_watch, true) then
    insert into public.issue_watchers (issue_id, user_id) values (p_issue_id, v_actor) on conflict do nothing;
  else
    delete from public.issue_watchers where issue_id = p_issue_id and user_id = v_actor;
  end if;
end $$;

create function public.reassign_issues_admin(p_from_user uuid, p_to_user uuid, p_reason text) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_reason text := app.require_reason(p_reason);
  v_iss public.issues;
  v_count int := 0;
  v_aud uuid[];
begin
  if p_to_user is not null and not exists (
    select 1 from public.profiles where id = p_to_user and status = 'active' and not is_ai
  ) then
    perform app.fail('PT422', '새 담당자는 활성 사람 계정이어야 합니다.');
  end if;
  for v_iss in
    select i.* from public.issues i
    left join public.builds b on b.id = i.build_id
    where i.assignee_id = p_from_user and i.deleted_at is null
      and i.status in ('todo', 'in_progress', 'review')
      and (b.id is null or b.status in ('planned', 'active'))
    order by i.id for update of i
  loop
    update public.issues
      set assignee_id = p_to_user, version = version + 1, updated_at = now(), updated_by = v_actor
      where id = v_iss.id;
    v_aud := app.issue_audience(v_iss.id, p_from_user);
    perform app.log(v_actor, 'issue', v_iss.id::text, 'issue_reassign',
      format('ISSUE-%s 담당자 일괄 변경', v_iss.id), v_reason, v_iss.build_id, null,
      jsonb_build_object(
        'before', jsonb_build_object('assignee_id', p_from_user),
        'after', jsonb_build_object('assignee_id', p_to_user),
        'audience', to_jsonb(v_aud)
      ));
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

create function public.close_build_v2(
  p_build_id bigint, p_status text, p_reason text,
  p_open_issues text default 'backlog', p_next_build_id bigint default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  v_bid bigint;
  v_src public.builds;
  v_dst public.builds;
  v_iss public.issues;
  v_moved int := 0;
  v_sort numeric(30, 10);
  v_counts jsonb;
  v_res jsonb;
  v_aud uuid[];
begin
  if p_status not in ('done', 'archived') then
    perform app.fail('PT422', 'close_build_v2는 done 또는 archived 상태만 지원합니다.');
  end if;
  if p_open_issues not in ('next', 'backlog') then
    perform app.fail('PT422', '미완료 이슈 처리 방식은 next 또는 backlog여야 합니다.');
  end if;
  if p_open_issues = 'next' then
    if p_next_build_id is null or p_next_build_id = p_build_id then
      perform app.fail('PT422', '이동할 다음 빌드를 선택하세요.');
    end if;
  end if;

  -- 출발·도착 빌드를 id 오름차순으로 잠근다
  for v_bid in
    select distinct x from unnest(array[p_build_id, case when p_open_issues = 'next' then p_next_build_id else null end]) x
    where x is not null order by 1
  loop
    if v_bid = p_build_id then
      select * into v_src from public.builds where id = v_bid for update;
      if not found then perform app.fail('PT404', '빌드를 찾을 수 없습니다.'); end if;
    else
      v_dst := app.lock_build_for_write(v_bid, v_actor);
    end if;
  end loop;

  -- 완료 시점 이슈 상태 스냅샷
  select jsonb_build_object(
    'todo', count(*) filter (where status = 'todo'),
    'in_progress', count(*) filter (where status = 'in_progress'),
    'review', count(*) filter (where status = 'review'),
    'done', count(*) filter (where status = 'done'),
    'canceled', count(*) filter (where status = 'canceled')
  ) into v_counts
  from public.issues where build_id = p_build_id and deleted_at is null;

  -- 미완료 이슈 이동
  for v_iss in
    select * from public.issues
    where build_id = p_build_id and deleted_at is null and status in ('todo', 'in_progress', 'review')
    order by id for update
  loop
    if p_open_issues = 'next' then
      v_sort := app.next_issue_sort_key(p_next_build_id, v_iss.status);
      update public.issues
        set build_id = p_next_build_id, item_id = null, sort_key = v_sort,
            version = version + 1, updated_at = now(), updated_by = v_actor
        where id = v_iss.id;
    else
      v_sort := app.next_issue_sort_key(null, v_iss.status);
      update public.issues
        set build_id = null, item_id = null, sort_key = v_sort,
            version = version + 1, updated_at = now(), updated_by = v_actor
        where id = v_iss.id;
    end if;
    v_aud := app.issue_audience(v_iss.id);
    perform app.log(v_actor, 'issue', v_iss.id::text, 'issue_build',
      format('ISSUE-%s: 빌드 %s 완료로 %s 이동', v_iss.id, v_src.name,
        case when p_open_issues = 'next' then 'Build ' || v_dst.name else '백로그' end),
      v_reason, case when p_open_issues = 'next' then p_next_build_id else p_build_id end, null,
      jsonb_build_object(
        'before', jsonb_build_object('build_id', p_build_id, 'item_id', v_iss.item_id),
        'after', jsonb_build_object('build_id', case when p_open_issues = 'next' then p_next_build_id else null end, 'item_id', null),
        'audience', to_jsonb(v_aud)
      ));
    v_moved := v_moved + 1;
  end loop;

  v_res := public.set_build_status(p_build_id, p_status, v_reason);

  -- 이슈 스냅샷 이력 기록
  perform app.log(v_actor, 'build', p_build_id::text, 'status',
    format('빌드 %s 완료 이슈 스냅샷 (이동 %s건)', v_src.name, v_moved),
    v_reason, p_build_id, null,
    jsonb_build_object('issue_counts', v_counts, 'moved_open_issues', v_moved, 'open_issues_target', p_open_issues, 'next_build_id', p_next_build_id));

  return v_res || jsonb_build_object('moved_issues', v_moved, 'issue_counts', v_counts);
end $$;

-- 권한 정리
revoke execute on all functions in schema app from public, anon;
revoke execute on function
  public.list_issues(jsonb, jsonb, integer),
  public.get_issue_stats(bigint),
  public.create_issue(jsonb),
  public.update_issue(bigint, integer, jsonb, text),
  public.move_issue(bigint, integer, text, bigint, bigint),
  public.set_issue_build(bigint, integer, bigint, bigint, text),
  public.delete_issue(bigint, integer, text),
  public.link_issue_spec(bigint, integer, bigint),
  public.unlink_issue_spec(bigint, integer, bigint),
  public.repin_issue_spec(bigint, integer, bigint),
  public.watch_issue(bigint, boolean),
  public.reassign_issues_admin(uuid, uuid, text),
  public.close_build_v2(bigint, text, text, text, bigint)
  from public, anon;

grant execute on function
  public.list_issues(jsonb, jsonb, integer),
  public.get_issue_stats(bigint),
  public.create_issue(jsonb),
  public.update_issue(bigint, integer, jsonb, text),
  public.move_issue(bigint, integer, text, bigint, bigint),
  public.set_issue_build(bigint, integer, bigint, bigint, text),
  public.delete_issue(bigint, integer, text),
  public.link_issue_spec(bigint, integer, bigint),
  public.unlink_issue_spec(bigint, integer, bigint),
  public.repin_issue_spec(bigint, integer, bigint),
  public.watch_issue(bigint, boolean),
  public.reassign_issues_admin(uuid, uuid, text),
  public.close_build_v2(bigint, text, text, text, bigint)
  to authenticated;

notify pgrst, 'reload schema';
