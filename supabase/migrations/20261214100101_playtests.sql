-- 빌드별 플레이테스트 회차와 결과
-- 회차(playtests) 아래에 시험 항목(playtest_items)과 가벼운 피드백(playtest_feedback)을 둔다.
--  · 회차는 빌드마다 1부터 세고, 열린 회차는 빌드당 하나다. 다음 회차는 앞 회차의 실패·미확인만 가져올 수 있다.
--  · 항목 제목은 회차에 적어 두는 사본이다. 빌드 항목의 상태·버전 고정은 바꾸지 않는다.
--  · 결과와 이슈는 서로를 바꾸지 않는다: 통과로 적어도 이슈를 닫지 않고, 이슈를 닫아도 결과는 그대로다.
--  · 완료·보관 빌드의 회차는 읽기만 한다(빌드 잠금 규칙 app.lock_build_for_write 그대로).
-- 이력은 entity_type 'build'로 남긴다(change_log 제약과 옛 앱의 이력 화면을 바꾸지 않는다).
-- 사람이 누르는 결과·피드백은 이력에 남기지 않는다(행에 남긴 사람과 시각이 있다). AI가 한 것은 모두 남긴다.
-- 잠금 순서: builds → playtests → playtest_items → issues.

create table public.playtests (
  id bigint generated always as identity primary key,
  build_id bigint not null references public.builds(id) on delete cascade,
  round integer not null check (round > 0),
  exe_version text not null default '' check (char_length(exe_version) <= 80),
  note text not null default '' check (char_length(note) <= 2000),
  status text not null default 'open' check (status in ('open', 'closed')),
  from_playtest_id bigint references public.playtests(id) on delete set null,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id),
  closed_at timestamptz,
  closed_by uuid references public.profiles(id),
  deleted_at timestamptz,
  unique (build_id, round),
  check ((status = 'closed') = (closed_at is not null))
);
create unique index playtests_one_open on public.playtests (build_id) where status = 'open' and deleted_at is null;

create table public.playtest_items (
  id bigint generated always as identity primary key,
  playtest_id bigint not null references public.playtests(id) on delete cascade,
  sort_order integer not null default 0,
  item_id bigint references public.build_items(id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  result text not null default 'unchecked' check (result in ('pass', 'fail', 'unchecked')),
  note text not null default '' check (char_length(note) <= 1000),
  issue_id bigint references public.issues(id) on delete set null,
  source_item_id bigint references public.playtest_items(id) on delete set null,
  checked_at timestamptz,
  checked_by uuid references public.profiles(id)
);
create unique index playtest_items_once on public.playtest_items (playtest_id, item_id) where item_id is not null;
create index playtest_items_order on public.playtest_items (playtest_id, sort_order, id);
create index playtest_items_issue on public.playtest_items (issue_id) where issue_id is not null;
create index playtest_items_item on public.playtest_items (item_id) where item_id is not null;

create table public.playtest_feedback (
  id bigint generated always as identity primary key,
  playtest_id bigint not null references public.playtests(id) on delete cascade,
  playtest_item_id bigint references public.playtest_items(id) on delete set null,
  body text not null check (char_length(btrim(body)) > 0 and octet_length(body) <= 4096),
  issue_id bigint references public.issues(id) on delete set null,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id),
  deleted_at timestamptz
);
create index playtest_feedback_list on public.playtest_feedback (playtest_id, id) where deleted_at is null;

alter table public.playtests enable row level security;
alter table public.playtest_items enable row level security;
alter table public.playtest_feedback enable row level security;
create policy members_read on public.playtests for select to authenticated using ((select app.is_member()));
create policy members_read on public.playtest_items for select to authenticated using ((select app.is_member()));
create policy members_read on public.playtest_feedback for select to authenticated using ((select app.is_member()));
revoke all on public.playtests, public.playtest_items, public.playtest_feedback from public, anon, authenticated;
grant select on public.playtests, public.playtest_items, public.playtest_feedback to authenticated;

create trigger playtests_frozen_guard before insert or update or delete on public.playtests
  for each row execute function app.trg_frozen_build_guard();

-- ── 읽기 뷰 ──
create view public.v_playtests with (security_invoker = true) as
select p.id, p.build_id, p.round, p.exe_version, p.note, p.status, p.from_playtest_id, f.round as from_round,
  p.created_at, p.created_by, c.display_name as created_by_name, p.closed_at, p.closed_by, x.display_name as closed_by_name,
  n.total as items_total, n.pass as items_pass, n.fail as items_fail, n.unchecked as items_unchecked,
  (select count(*)::int from public.playtest_feedback k where k.playtest_id = p.id and k.deleted_at is null) as feedback_count
from public.playtests p
left join public.playtests f on f.id = p.from_playtest_id
left join public.profiles c on c.id = p.created_by
left join public.profiles x on x.id = p.closed_by
cross join lateral (
  select count(*)::int as total, (count(*) filter (where i.result = 'pass'))::int as pass,
    (count(*) filter (where i.result = 'fail'))::int as fail, (count(*) filter (where i.result = 'unchecked'))::int as unchecked
  from public.playtest_items i where i.playtest_id = p.id) n
where p.deleted_at is null;

create view public.v_playtest_items with (security_invoker = true) as
select i.id, i.playtest_id, i.sort_order, i.item_id, i.title, i.result, i.note, i.issue_id, i.source_item_id,
  i.checked_at, i.checked_by, c.display_name as checked_by_name, b.discipline,
  s.title as issue_title, s.status as issue_status, (s.deleted_at is not null) as issue_deleted,
  o.result as previous_result, o.note as previous_note
from public.playtest_items i
join public.playtests p on p.id = i.playtest_id and p.deleted_at is null
left join public.profiles c on c.id = i.checked_by
left join public.build_items b on b.id = i.item_id
left join public.issues s on s.id = i.issue_id
left join public.playtest_items o on o.id = i.source_item_id;

create view public.v_playtest_feedback with (security_invoker = true) as
select k.id, k.playtest_id, k.playtest_item_id, i.title as item_title, k.body, k.issue_id, k.created_at, k.created_by,
  c.display_name as created_by_name, s.title as issue_title, s.status as issue_status, (s.deleted_at is not null) as issue_deleted
from public.playtest_feedback k
join public.playtests p on p.id = k.playtest_id and p.deleted_at is null
left join public.playtest_items i on i.id = k.playtest_item_id
left join public.profiles c on c.id = k.created_by
left join public.issues s on s.id = k.issue_id
where k.deleted_at is null;

revoke all on public.v_playtests, public.v_playtest_items, public.v_playtest_feedback from public, anon, authenticated;
grant select on public.v_playtests, public.v_playtest_items, public.v_playtest_feedback to authenticated;

-- ── 도우미 ──
-- 빌드를 먼저 잠그고(완료·보관이면 거절) 회차를 잠근다
create function app.lock_playtest(p_id bigint, p_actor uuid, p_open boolean) returns public.playtests
language plpgsql security definer set search_path = '' as $$
declare
  v_build bigint;
  t public.playtests;
begin
  select build_id into v_build from public.playtests where id = p_id and deleted_at is null;
  if not found then perform app.fail('PT404', '플레이테스트 회차를 찾을 수 없습니다.'); end if;
  perform app.lock_build_for_write(v_build, p_actor);
  select * into t from public.playtests where id = p_id and deleted_at is null for update;
  if not found then perform app.fail('PT404', '플레이테스트 회차를 찾을 수 없습니다.'); end if;
  if p_open and t.status <> 'open' then
    perform app.fail('PT422', format('%s회차는 종료됐습니다. 다시 열거나 다음 회차를 시작하세요.', t.round));
  end if;
  return t;
end $$;

create function app.log_playtest(t public.playtests, p_actor uuid, p_action text, p_summary text,
  p_reason text default null, p_data jsonb default '{}', p_ai_only boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_ai_only and not coalesce((select pr.is_ai from app.principal() pr), false) then return; end if;
  perform app.log(p_actor, 'build', t.build_id::text, 'update',
    format('Build %s 플레이테스트 %s회차: %s', (select b.name from public.builds b where b.id = t.build_id), t.round, p_summary),
    p_reason, t.build_id, null, jsonb_build_object('playtest_id', t.id, 'round', t.round, 'playtest', p_action) || p_data);
end $$;

-- 항목 넣기: [{"item_id": 1} | {"title": "직접 적은 항목"}]. 이미 있는 빌드 항목은 건너뛴다
create function app.insert_playtest_items(t public.playtests, p_items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_n integer;
  v_sort integer;
begin
  if jsonb_typeof(p_items) is distinct from 'array' then perform app.fail('PT422', '항목 목록이 올바르지 않습니다.'); end if;
  if exists (select 1 from jsonb_array_elements(p_items) x
      where (x->>'item_id') is not null and not exists (
        select 1 from public.build_items b where b.id = (x->>'item_id')::bigint and b.build_id = t.build_id)) then
    perform app.fail('PT422', '이 빌드에 없는 항목이 들어 있습니다.');
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) x where (x->>'item_id') is null
      and char_length(btrim(coalesce(x->>'title', ''))) not between 1 and 200) then
    perform app.fail('PT422', '항목 제목은 1~200자로 입력하세요.');
  end if;
  select coalesce(max(sort_order), 0) into v_sort from public.playtest_items where playtest_id = t.id;
  insert into public.playtest_items (playtest_id, sort_order, item_id, title)
  select t.id, v_sort + (row_number() over (order by x.n))::int, b.id, coalesce(b.title, btrim(x.v->>'title'))
  from (
    select distinct on (coalesce(e.v->>'item_id', 't' || e.n)) e.v, e.n
    from jsonb_array_elements(p_items) with ordinality e(v, n) order by coalesce(e.v->>'item_id', 't' || e.n), e.n
  ) x left join public.build_items b on b.id = (x.v->>'item_id')::bigint
  where b.id is null or not exists (select 1 from public.playtest_items i where i.playtest_id = t.id and i.item_id = b.id);
  get diagnostics v_n = row_count;
  if (select count(*) from public.playtest_items where playtest_id = t.id) > 500 then
    perform app.fail('PT422', '한 회차에는 항목을 500개까지 넣을 수 있습니다.');
  end if;
  return v_n;
end $$;

-- ── 회차 ──
-- p: build_id, exe_version?, note?, items?([{item_id}|{title}]), from_playtest_id?(실패·미확인만 가져온다), close_open?
create function app.create_playtest__core(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  b public.builds;
  o public.playtests;
  f public.playtests;
  t public.playtests;
  v_items jsonb := coalesce(p->'items', '[]'::jsonb);
  v_n integer := 0;
begin
  if app.refresh_usage() in ('limit', 'danger') and not app.is_admin(v_actor) then
    perform app.fail('PT507', '저장 공간 제한으로 새 회차를 만들 수 없습니다.');
  end if;
  b := app.lock_build_for_write((p->>'build_id')::bigint, v_actor);
  if (p->>'from_playtest_id') is not null then
    select * into f from public.playtests
      where id = (p->>'from_playtest_id')::bigint and build_id = b.id and deleted_at is null for update;
    if not found then perform app.fail('PT404', '가져올 회차를 이 빌드에서 찾을 수 없습니다.'); end if;
  end if;
  select * into o from public.playtests where build_id = b.id and status = 'open' and deleted_at is null for update;
  if found then
    if not coalesce((p->>'close_open')::boolean, false) then
      perform app.fail('PT409', format('%s회차가 아직 진행 중입니다. 종료한 뒤 시작하세요.', o.round), jsonb_build_object('playtest_id', o.id));
    end if;
    update public.playtests set status = 'closed', closed_at = now(), closed_by = v_actor where id = o.id returning * into o;
    perform app.log_playtest(o, v_actor, 'close', '종료');
  end if;
  insert into public.playtests (build_id, round, exe_version, note, from_playtest_id, created_by)
  values (b.id, (select coalesce(max(round), 0) + 1 from public.playtests where build_id = b.id),
    btrim(coalesce(p->>'exe_version', '')), btrim(coalesce(p->>'note', '')), f.id, v_actor)
  returning * into t;
  if f.id is not null then
    insert into public.playtest_items (playtest_id, sort_order, item_id, title, issue_id, source_item_id)
    select t.id, (row_number() over (order by i.sort_order, i.id))::int, i.item_id, coalesce(bi.title, i.title), i.issue_id, i.id
    from public.playtest_items i left join public.build_items bi on bi.id = i.item_id
    where i.playtest_id = f.id and i.result <> 'pass';
    get diagnostics v_n = row_count;
    if v_n = 0 and v_items = '[]'::jsonb then
      perform app.fail('PT422', format('%s회차에 실패·미확인 항목이 없습니다.', f.round));
    end if;
  end if;
  v_n := v_n + app.insert_playtest_items(t, v_items);
  perform app.log_playtest(t, v_actor, 'start', format('시작 (항목 %s개%s)', v_n,
    case when f.id is null then '' else format(', %s회차의 실패·미확인', f.round) end), null, jsonb_build_object('items', v_n));
  return t.id;
end $$;

-- p_patch: exe_version?, note?, status?(open|closed)
create function app.update_playtest__core(p_id bigint, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  t public.playtests := app.lock_playtest(p_id, v_actor, false);
  v_status text := coalesce(p_patch->>'status', t.status);
begin
  if v_status not in ('open', 'closed') then perform app.fail('PT422', '회차 상태가 올바르지 않습니다.'); end if;
  if v_status = 'open' and t.status = 'closed' and exists (
      select 1 from public.playtests x where x.build_id = t.build_id and x.status = 'open' and x.deleted_at is null) then
    perform app.fail('PT409', '다른 회차가 진행 중입니다. 먼저 종료하세요.');
  end if;
  update public.playtests set
    exe_version = btrim(coalesce(p_patch->>'exe_version', exe_version)), note = btrim(coalesce(p_patch->>'note', note)), status = v_status,
    closed_at = case when v_status = 'open' then null else coalesce(closed_at, now()) end,
    closed_by = case when v_status = 'open' then null else coalesce(closed_by, v_actor) end
  where id = t.id;
  perform app.log_playtest(t, v_actor, case when v_status = t.status then 'edit' when v_status = 'closed' then 'close' else 'reopen' end,
    case when v_status = t.status then '정보 수정' when v_status = 'closed' then '종료' else '다시 열기' end);
end $$;

create function app.delete_playtest__core(p_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  t public.playtests := app.lock_playtest(p_id, v_actor, false);
begin
  if t.created_by <> v_actor and not app.is_admin(v_actor) then
    perform app.fail('PT403', '회차는 만든 사람과 관리자만 지울 수 있습니다.');
  end if;
  update public.playtests set deleted_at = now() where id = t.id;
  perform app.log_playtest(t, v_actor, 'delete', '삭제', v_reason);
end $$;

create function app.add_playtest_items__core(p_id bigint, p_items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  t public.playtests := app.lock_playtest(p_id, v_actor, true);
  v_n integer := app.insert_playtest_items(t, p_items);
begin
  perform app.log_playtest(t, v_actor, 'items', format('항목 %s개 추가', v_n), null, jsonb_build_object('items', v_n), true);
  return v_n;
end $$;

create function app.remove_playtest_item__core(p_item_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  t public.playtests;
  i public.playtest_items;
begin
  t := app.lock_playtest((select playtest_id from public.playtest_items where id = p_item_id), v_actor, true);
  delete from public.playtest_items where id = p_item_id returning * into i;
  -- 결과가 적힌 항목을 빼면 그 결과가 사라지므로 사람이 해도 이력에 남긴다
  perform app.log_playtest(t, v_actor, 'items', format('항목 빼기: %s', i.title), null,
    jsonb_build_object('result', i.result, 'note', i.note), i.result = 'unchecked');
end $$;

-- ── 결과 ──
-- p_results: [{"id": 1, "result": "pass|fail|unchecked", "note": "…"}]. note나 result를 빼면 그대로 둔다
create function app.set_playtest_results__core(p_id bigint, p_results jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  t public.playtests := app.lock_playtest(p_id, v_actor, true);
  v_n integer;
begin
  if jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results) not between 1 and 500 then
    perform app.fail('PT422', '결과 목록이 올바르지 않습니다.');
  end if;
  if exists (select 1 from jsonb_array_elements(p_results) x where x->>'result' not in ('pass', 'fail', 'unchecked')) then
    perform app.fail('PT422', '결과는 pass, fail, unchecked 중 하나입니다.');
  end if;
  if exists (select 1 from jsonb_array_elements(p_results) x where char_length(btrim(x->>'note')) > 1000) then
    perform app.fail('PT422', '메모는 1,000자까지 쓸 수 있습니다.');
  end if;
  if exists (select 1 from jsonb_array_elements(p_results) x where not exists (
      select 1 from public.playtest_items i where i.id = (x->>'id')::bigint and i.playtest_id = t.id)) then
    perform app.fail('PT404', '이 회차에 없는 항목이 들어 있습니다.');
  end if;
  update public.playtest_items i set
    result = coalesce(x.v->>'result', i.result), note = btrim(coalesce(x.v->>'note', i.note)),
    checked_at = case when coalesce(x.v->>'result', i.result) = 'unchecked' then null else now() end,
    checked_by = case when coalesce(x.v->>'result', i.result) = 'unchecked' then null else v_actor end
  from (select distinct on ((e.v->>'id')::bigint) e.v from jsonb_array_elements(p_results) with ordinality e(v, n)
        order by (e.v->>'id')::bigint, e.n desc) x
  where i.id = (x.v->>'id')::bigint and i.playtest_id = t.id;
  get diagnostics v_n = row_count;
  perform app.log_playtest(t, v_actor, 'results', format('결과 %s개 기록', v_n), null, jsonb_build_object('results', p_results), true);
  return v_n;
end $$;

-- ── 피드백 ──
-- p: playtest_id, playtest_item_id?, body(한 줄 + 붙인 스크린샷 ![..](att:<id>))
create function app.add_playtest_feedback__core(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  t public.playtests;
  v_item bigint := (p->>'playtest_item_id')::bigint;
  v_body text := btrim(coalesce(p->>'body', ''), e' \n\r\t');
  v_id bigint;
begin
  if app.refresh_usage() in ('limit', 'danger') and not app.is_admin(v_actor) then
    perform app.fail('PT507', '저장 공간 제한으로 피드백을 남길 수 없습니다.');
  end if;
  t := app.lock_playtest((p->>'playtest_id')::bigint, v_actor, true);
  if v_body = '' or octet_length(v_body) > 4096 then perform app.fail('PT422', '피드백은 비울 수 없고 4KB까지 쓸 수 있습니다.'); end if;
  if v_item is not null and not exists (select 1 from public.playtest_items where id = v_item and playtest_id = t.id) then
    perform app.fail('PT422', '이 회차에 없는 항목입니다.');
  end if;
  if (select count(*) from public.playtest_feedback where playtest_id = t.id) >= 2000 then
    perform app.fail('PT422', '한 회차에는 피드백을 2,000개까지 남길 수 있습니다.');
  end if;
  insert into public.playtest_feedback (playtest_id, playtest_item_id, body, created_by)
    values (t.id, v_item, v_body, v_actor) returning id into v_id;
  perform app.log_playtest(t, v_actor, 'feedback', '피드백 추가', null, jsonb_build_object('feedback_id', v_id), true);
  return v_id;
end $$;

create function app.delete_playtest_feedback__core(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  k public.playtest_feedback;
  t public.playtests;
begin
  select * into k from public.playtest_feedback where id = p_id and deleted_at is null;
  if not found then perform app.fail('PT404', '피드백을 찾을 수 없습니다.'); end if;
  t := app.lock_playtest(k.playtest_id, v_actor, false);
  if k.created_by <> v_actor and not app.is_admin(v_actor) then
    perform app.fail('PT403', '피드백은 쓴 사람과 관리자만 지울 수 있습니다.');
  end if;
  update public.playtest_feedback set deleted_at = now() where id = p_id and deleted_at is null;
  perform app.log_playtest(t, v_actor, 'feedback', '피드백 삭제', null, jsonb_build_object('feedback_id', p_id), k.created_by = v_actor);
end $$;

-- ── 이슈로 올리기 ──
-- p: playtest_item_id | feedback_id, issue_id?(있는 이슈에 잇기), new_issue?(이어진 이슈가 있어도 새로), title?, priority?, assignee_id?
-- 돌려줌: {issue_id, created}. 이미 이어진 이슈가 있으면 그 이슈를 돌려준다(두 번 눌러도 하나).
create function app.promote_playtest__core(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_item_id bigint := (p->>'playtest_item_id')::bigint;
  v_fb_id bigint := (p->>'feedback_id')::bigint;
  v_link bigint := (p->>'issue_id')::bigint;
  t public.playtests;
  i public.playtest_items;
  k public.playtest_feedback;
  v_issue bigint;
  v_title text;
  v_desc text;
  v_build bigint;
  v_extra bigint[] := '{}';
  v_created boolean := false;
begin
  if (v_item_id is null) = (v_fb_id is null) then perform app.fail('PT422', '항목이나 피드백 하나를 고르세요.'); end if;
  t := app.lock_playtest(case when v_fb_id is null then (select playtest_id from public.playtest_items where id = v_item_id)
    else (select playtest_id from public.playtest_feedback where id = v_fb_id and deleted_at is null) end, v_actor, false);
  if v_fb_id is not null then
    select * into k from public.playtest_feedback where id = v_fb_id for update;
    v_item_id := k.playtest_item_id;
  end if;
  if v_item_id is not null then select * into i from public.playtest_items where id = v_item_id for update; end if;

  if v_link is not null then
    perform 1 from public.issues where id = v_link and deleted_at is null for share;
    if not found then perform app.fail('PT404', '이슈를 찾을 수 없습니다.'); end if;
    v_issue := v_link;
  else
    if not coalesce((p->>'new_issue')::boolean, false) then
      select s.id into v_issue from public.issues s
        where s.id = (case when v_fb_id is null then i.issue_id else k.issue_id end) and s.deleted_at is null;
      if found then return jsonb_build_object('issue_id', v_issue, 'created', false); end if;
    end if;
    if v_fb_id is null and i.result <> 'fail' then perform app.fail('PT422', '실패로 적은 항목만 이슈로 올릴 수 있습니다.'); end if;
    v_title := nullif(btrim(coalesce(p->>'title', '')), '');
    if v_title is null and v_fb_id is null then v_title := i.title; end if;
    if v_title is null then
      v_title := left(btrim(split_part(btrim(regexp_replace(k.body, '!?\[[^\]]*\]\(att:[^)]*\)', '', 'g'), e' \n\r\t'), e'\n', 1)), 120);
      if v_title = '' then v_title := coalesce(i.title, format('플레이테스트 %s회차 피드백', t.round)); end if;
    end if;
    -- 뷰어는 빌드에 바로 이슈를 만들 수 없다(기존 규칙): 빌드 항목이 없으면 백로그로 간다
    v_build := case when i.item_id is null and app.my_role() = 'viewer' then null else t.build_id end;
    v_desc := format('Build %s 플레이테스트 %s회차%s%s', (select name from public.builds where id = t.build_id), t.round,
      case when t.exe_version = '' then '' else format(' (실행 파일 %s)', t.exe_version) end,
      case when i.id is null then '' else format(e'\n항목: %s', i.title) end);
    if v_fb_id is not null then v_desc := v_desc || e'\n\n' || k.body;
    else
      if i.note <> '' then v_desc := v_desc || e'\n\n' || i.note; end if;
      -- 이 항목에 남긴 피드백(아직 이슈가 없는 것)을 함께 옮긴다. 이슈 설명 상한(16KB) 안에서만
      select v_desc || coalesce(string_agg(e'\n\n' || x.body, '' order by x.id), ''), coalesce(array_agg(x.id), '{}')
        into v_desc, v_extra
      from (select f.id, f.body, sum(octet_length(f.body) + 2) over (order by f.id) as used
        from public.playtest_feedback f where f.playtest_item_id = i.id and f.deleted_at is null and f.issue_id is null) x
      where x.used <= 10000;
    end if;
    v_issue := public.create_issue(jsonb_build_object('title', v_title, 'description', v_desc, 'type', 'bug',
      'priority', coalesce(nullif(p->>'priority', ''), 'p2'), 'assignee_id', p->>'assignee_id',
      'build_id', v_build, 'item_id', case when v_build is null then null else i.item_id end,
      'discipline', (select discipline from public.build_items where id = i.item_id), 'labels', jsonb_build_array('플레이테스트')));
    v_created := true;
  end if;

  if v_fb_id is null then
    update public.playtest_items set issue_id = v_issue where id = i.id;
    update public.playtest_feedback set issue_id = v_issue where id = any (v_extra);
  else
    update public.playtest_feedback set issue_id = v_issue where id = k.id;
  end if;
  perform app.log_playtest(t, v_actor, 'promote', format('%s ISSUE-%s', case when v_created then '이슈로 올림' else '이슈에 연결' end, v_issue),
    null, jsonb_build_object('issue_id', v_issue, 'playtest_item_id', i.id, 'feedback_id', k.id));
  return jsonb_build_object('issue_id', v_issue, 'created', v_created);
end $$;

-- ── 스크린샷 첨부: playtests/<회차 id>/<uuid>.<확장자>, 이미지만 ──
-- playtest_id에는 외래 키를 걸지 않는다. 빌드를 지우면 회차가 함께 지워지는데, 첨부 행은 남아야
-- 고아 첨부 정리가 저장소의 파일까지 지울 수 있다(외래 키가 있으면 빌드 삭제가 막히거나 파일이 남는다).
alter table public.attachments add column playtest_id bigint;
alter table public.attachments drop constraint attachments_owner_check;
alter table public.attachments add constraint attachments_owner_check check (num_nonnulls(document_id, issue_id, playtest_id) = 1);
create index attachments_playtest_idx on public.attachments (playtest_id) where playtest_id is not null;

create function app.valid_playtest_attachment_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  m text[] := regexp_match(p_name, '^playtests/([1-9][0-9]{0,17})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif)$');
begin
  if m is null or not app.is_member() then return false; end if;
  if app.my_role() = 'ai_drafter' and not app.ai_upload_allowed() then return false; end if;
  if exists (select 1 from public.attachments where storage_path = p_name) then return false; end if;
  return exists (select 1 from public.playtests t join public.builds b on b.id = t.build_id
    where t.id = m[1]::bigint and t.deleted_at is null and t.status = 'open' and b.status not in ('done', 'archived'));
end $$;
create policy playtest_attachments_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'attachments' and app.valid_playtest_attachment_path(name));

create function app.register_playtest_attachment__core(p_playtest_id bigint, p_storage_path text, p_original_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  t public.playtests;
  o record;
  v_id uuid;
  v_name text := left(btrim(coalesce(p_original_name, '')), 200);
  v_mime text;
begin
  t := app.lock_playtest(p_playtest_id, v_actor, true);
  if p_storage_path is null
     or p_storage_path !~ '^playtests/[1-9][0-9]{0,17}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif)$'
     or split_part(p_storage_path, '/', 2) <> p_playtest_id::text then
    perform app.fail('PT422', '첨부 경로가 올바르지 않습니다.');
  end if;
  v_id := substring(p_storage_path from '([0-9a-f-]{36})\.[a-z]+$')::uuid;
  if exists (select 1 from public.attachments where storage_path = p_storage_path) then return v_id; end if;
  select so.owner, so.owner_id, so.metadata into o
    from storage.objects so where so.bucket_id = 'attachments' and so.name = p_storage_path;
  if not found then perform app.fail('PT404', '업로드된 파일을 찾을 수 없습니다.'); end if;
  if coalesce(o.owner::text, o.owner_id) is distinct from v_actor::text then
    perform app.fail('PT403', '본인이 올린 파일만 등록할 수 있습니다.');
  end if;
  v_mime := coalesce(o.metadata ->> 'mimetype', 'application/octet-stream');
  if v_mime not in ('image/png', 'image/jpeg', 'image/webp', 'image/gif') then
    perform app.fail('PT422', '플레이테스트에는 이미지만 첨부할 수 있습니다.');
  end if;
  perform pg_advisory_xact_lock(hashtext('attachment_storage_budget'));
  update app.storage_usage_cache set bytes = (select coalesce(sum(size_bytes),0) from public.attachments), measured_at = clock_timestamp()
    where id = 1 and measured_at < clock_timestamp() - interval '10 minutes';
  update app.storage_usage_cache set bytes = bytes + coalesce((o.metadata->>'size')::bigint,0) where id = 1;
  if not app.is_admin(v_actor) and app.read_usage_level() in ('limit', 'danger') then
    perform app.fail('PT507', '첨부 저장 공간 제한에 도달했습니다.');
  end if;
  if (select bytes from app.storage_usage_cache where id = 1) > 1073741824 then
    perform app.fail('PT507', '첨부 저장 공간이 가득 찼습니다.');
  end if;
  if v_name = '' then v_name := v_id::text; end if;
  insert into public.attachments (id, playtest_id, storage_path, original_name, mime, size_bytes, created_by)
    values (v_id, p_playtest_id, p_storage_path, v_name, v_mime, coalesce((o.metadata ->> 'size')::bigint, 0), v_actor);
  perform app.log(v_actor, 'attachment', v_id::text, 'create', format('플레이테스트 %s회차에 첨부 추가: %s', t.round, v_name),
    null, t.build_id, null, jsonb_build_object('mime', v_mime, 'size', (o.metadata ->> 'size')::bigint, 'playtest_id', p_playtest_id));
  return v_id;
end $$;

-- 고아 첨부 판정: 플레이테스트 첨부는 살아 있는 회차의 피드백, 또는 올린 이슈의 설명·댓글이 가리키면 쓰는 중이다
create or replace function app.attachment_in_use(a public.attachments) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when a.playtest_id is not null then
      exists (select 1 from public.playtest_feedback k join public.playtests t on t.id = k.playtest_id
        where k.playtest_id = a.playtest_id and k.deleted_at is null and t.deleted_at is null
          and position(lower(a.id::text) in lower(k.body)) > 0)
      or exists (select 1 from public.issues i where position(lower(a.id::text) in lower(i.description)) > 0)
      or exists (select 1 from public.comments c where c.target_type = 'issue' and c.deleted_at is null
        and position(lower(a.id::text) in lower(c.body)) > 0)
    when a.issue_id is null then
      exists (select 1 from public.revision_attachments ra where ra.attachment_id = a.id)
    else
      exists (select 1 from public.issues i where i.id = a.issue_id and position(lower(a.id::text) in lower(i.description)) > 0)
      or exists (select 1 from public.comments c where c.target_type = 'issue' and c.target_id = a.issue_id
        and c.deleted_at is null and position(lower(a.id::text) in lower(c.body)) > 0)
  end
$$;

-- ── 실행 권한과 AI 게이트 ──
insert into app.pt_ops (op, cap, is_write) values
  ('create_playtest', 'build.write', true),
  ('update_playtest', 'build.write', true),
  ('delete_playtest', 'build.close', true),
  ('add_playtest_items', 'build.write', true),
  ('remove_playtest_item', 'build.write', true),
  ('set_playtest_results', 'issue.write', true),
  ('add_playtest_feedback', 'comment', true),
  ('delete_playtest_feedback', 'comment', true),
  ('promote_playtest', 'issue.write', true),
  ('register_playtest_attachment', 'attachment', true);

revoke all on function app.lock_playtest(bigint, uuid, boolean), app.insert_playtest_items(public.playtests, jsonb),
  app.log_playtest(public.playtests, uuid, text, text, text, jsonb, boolean), app.valid_playtest_attachment_path(text),
  app.attachment_in_use(public.attachments) from public, anon, authenticated, service_role;
grant execute on function app.valid_playtest_attachment_path(text) to authenticated;

revoke all on function app.create_playtest__core(jsonb) from public, anon, authenticated, service_role;
create function public.create_playtest(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('create_playtest');
  v_result := app.create_playtest__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.create_playtest(jsonb) from public;
grant execute on function public.create_playtest(jsonb) to authenticated, service_role;

revoke all on function app.update_playtest__core(bigint, jsonb) from public, anon, authenticated, service_role;
create function public.update_playtest(p_id bigint, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('update_playtest');
  perform app.update_playtest__core(p_id, p_patch);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.update_playtest(bigint, jsonb) from public;
grant execute on function public.update_playtest(bigint, jsonb) to authenticated, service_role;

revoke all on function app.delete_playtest__core(bigint, text) from public, anon, authenticated, service_role;
create function public.delete_playtest(p_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('delete_playtest');
  perform app.delete_playtest__core(p_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.delete_playtest(bigint, text) from public;
grant execute on function public.delete_playtest(bigint, text) to authenticated, service_role;

revoke all on function app.add_playtest_items__core(bigint, jsonb) from public, anon, authenticated, service_role;
create function public.add_playtest_items(p_id bigint, p_items jsonb) returns integer
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result integer;
begin
  perform app.pt_gate('add_playtest_items');
  v_result := app.add_playtest_items__core(p_id, p_items);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.add_playtest_items(bigint, jsonb) from public;
grant execute on function public.add_playtest_items(bigint, jsonb) to authenticated, service_role;

revoke all on function app.remove_playtest_item__core(bigint) from public, anon, authenticated, service_role;
create function public.remove_playtest_item(p_item_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('remove_playtest_item');
  perform app.remove_playtest_item__core(p_item_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.remove_playtest_item(bigint) from public;
grant execute on function public.remove_playtest_item(bigint) to authenticated, service_role;

revoke all on function app.set_playtest_results__core(bigint, jsonb) from public, anon, authenticated, service_role;
create function public.set_playtest_results(p_id bigint, p_results jsonb) returns integer
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result integer;
begin
  perform app.pt_gate('set_playtest_results');
  v_result := app.set_playtest_results__core(p_id, p_results);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.set_playtest_results(bigint, jsonb) from public;
grant execute on function public.set_playtest_results(bigint, jsonb) to authenticated, service_role;

revoke all on function app.add_playtest_feedback__core(jsonb) from public, anon, authenticated, service_role;
create function public.add_playtest_feedback(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('add_playtest_feedback');
  v_result := app.add_playtest_feedback__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.add_playtest_feedback(jsonb) from public;
grant execute on function public.add_playtest_feedback(jsonb) to authenticated, service_role;

revoke all on function app.delete_playtest_feedback__core(bigint) from public, anon, authenticated, service_role;
create function public.delete_playtest_feedback(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('delete_playtest_feedback');
  perform app.delete_playtest_feedback__core(p_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.delete_playtest_feedback(bigint) from public;
grant execute on function public.delete_playtest_feedback(bigint) to authenticated, service_role;

revoke all on function app.promote_playtest__core(jsonb) from public, anon, authenticated, service_role;
create function public.promote_playtest(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('promote_playtest');
  v_result := app.promote_playtest__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.promote_playtest(jsonb) from public;
grant execute on function public.promote_playtest(jsonb) to authenticated, service_role;

revoke all on function app.register_playtest_attachment__core(bigint, text, text) from public, anon, authenticated, service_role;
create function public.register_playtest_attachment(p_playtest_id bigint, p_storage_path text, p_original_name text) returns uuid
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result uuid;
begin
  perform app.pt_gate('register_playtest_attachment');
  v_result := app.register_playtest_attachment__core(p_playtest_id, p_storage_path, p_original_name);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.register_playtest_attachment(bigint, text, text) from public;
grant execute on function public.register_playtest_attachment(bigint, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
