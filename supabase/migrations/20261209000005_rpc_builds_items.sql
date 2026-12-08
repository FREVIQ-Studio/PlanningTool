-- 빌드·카테고리·반영 항목 RPC (DESIGN.md 6.1, 6.3, 6.4, 6.6, 6.7, 9.2)
-- 잠금 순서: builds(id 오름차순) → categories → build_items(id 오름차순) → documents

create function app.check_item_discipline(p text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p is null or p not in ('dev', 'art3d', 'common') then
    raise exception using errcode = 'PT422', message = '직군은 dev, art3d, common 중 하나여야 합니다.';
  end if;
end $$;

create function app.check_build_name(p_name text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v text := lower(btrim(coalesce(p_name, '')));
begin
  if v !~ '^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})(-[a-z0-9]{1,20})?$' then
    raise exception using errcode = 'PT422',
      message = '빌드 이름은 0.0.1처럼 숫자.숫자.숫자 형식이어야 합니다 (각 0~9999, 앞자리 0 없음, 접미사는 -hotfix처럼 영소문자·숫자).';
  end if;
  return v;
end $$;

-- 항목 잠금: 항목의 빌드를 먼저 잠그고(동결·관리자 규칙 검사) 항목을 잠근다
create function app.lock_item_for_write(p_item_id bigint, p_actor uuid) returns public.build_items
language plpgsql security definer set search_path = '' as $$
declare
  v_bid bigint;
  i public.build_items;
begin
  select build_id into v_bid from public.build_items where id = p_item_id;
  if not found then
    perform app.fail('PT404', '반영 항목을 찾을 수 없습니다.');
  end if;
  if v_bid is not null then
    perform app.lock_build_for_write(v_bid, p_actor);
  end if;
  select * into i from public.build_items where id = p_item_id for update;
  if i.build_id is distinct from v_bid then
    perform app.fail('PT409', '다른 사용자가 이 항목을 동시에 옮겼습니다. 화면을 새로 고치고 다시 시도하세요.');
  end if;
  return i;
end $$;

create function app.item_json(i public.build_items) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', i.id, 'build_id', i.build_id, 'category_id', i.category_id, 'title', i.title,
    'discipline', i.discipline, 'kind', i.kind, 'status', i.status, 'scope_note', i.scope_note,
    'document_id', i.document_id, 'pinned_revision_id', i.pinned_revision_id,
    'pinned_version', (select r.version_no from public.doc_revisions r where r.id = i.pinned_revision_id),
    'carried_from_item_id', i.carried_from_item_id)
$$;

-- 완료 시점 스냅샷 (DESIGN 6.4)
create function app.build_snapshot(p_build_id bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'item_id', i.id, 'title', i.title, 'category', c.name, 'discipline', i.discipline, 'status', i.status,
    'scope_note', i.scope_note, 'document_id', i.document_id, 'pinned_revision_id', i.pinned_revision_id,
    'pinned_version', r.version_no) order by c.sort_order nulls first, i.sort_order, i.id), '[]'::jsonb)
  from public.build_items i
  left join public.categories c on c.id = i.category_id
  left join public.doc_revisions r on r.id = i.pinned_revision_id
  where i.build_id = p_build_id
$$;

-- 같은 형제 목록 안에서 한 칸 이동 (ids는 현재 순서)
create function app.swap_order(p_ids bigint[], p_id bigint, p_direction text) returns bigint[]
language plpgsql immutable set search_path = '' as $$
declare
  v_pos int := array_position(p_ids, p_id);
  v_to int;
  v_ids bigint[] := p_ids;
begin
  v_to := v_pos + case when p_direction = 'up' then -1 else 1 end;
  if v_pos is null or v_to < 1 or v_to > cardinality(p_ids) then
    return null;
  end if;
  v_ids[v_pos] := p_ids[v_to];
  v_ids[v_to] := p_id;
  return v_ids;
end $$;

-- ── 빌드 ─────────────────────────────────────────────────────
create function public.create_build(
  p_name text, p_title text default null, p_description text default '', p_target_date date default null,
  p_copy_categories_from bigint default null
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_name text := app.check_build_name(p_name);
  v_id bigint;
begin
  if exists (select 1 from public.builds where name = v_name) then
    perform app.fail('PT409', format('빌드 %s이(가) 이미 있습니다.', v_name));
  end if;
  insert into public.builds (name, title, description, target_date, created_by, updated_by)
    values (v_name, nullif(btrim(coalesce(p_title, '')), ''), coalesce(p_description, ''), p_target_date, v_actor, v_actor)
    returning id into v_id;
  if p_copy_categories_from is not null then
    insert into public.categories (build_id, name, sort_order)
      select v_id, c.name, c.sort_order from public.categories c where c.build_id = p_copy_categories_from;
  end if;
  perform app.log(v_actor, 'build', v_id::text, 'create', format('빌드 %s 생성', v_name), null, v_id, null,
    jsonb_build_object('name', v_name, 'copied_categories_from', p_copy_categories_from));
  return v_id;
end $$;

create function public.update_build(p_id bigint, p_title text, p_description text, p_target_date date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  b public.builds := app.lock_build_for_write(p_id, v_actor);
begin
  update public.builds
    set title = nullif(btrim(coalesce(p_title, '')), ''), description = coalesce(p_description, ''),
        target_date = p_target_date, updated_at = now(), updated_by = v_actor
    where id = p_id;
  perform app.log(v_actor, 'build', p_id::text, 'update', format('빌드 %s 정보 변경', b.name), null, p_id, null,
    jsonb_build_object('before', jsonb_build_object('title', b.title, 'description', b.description, 'target_date', b.target_date),
                       'after', jsonb_build_object('title', p_title, 'description', p_description, 'target_date', p_target_date)));
end $$;

create function public.rename_build(p_id bigint, p_name text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  v_name text := app.check_build_name(p_name);
  b public.builds := app.lock_build_for_write(p_id, v_actor);
begin
  if b.first_done_at is not null then
    perform app.fail('PT422', '한 번 완료된 빌드는 이름을 바꿀 수 없습니다.');
  end if;
  if b.name = v_name then
    return;
  end if;
  if exists (select 1 from public.builds where name = v_name) then
    perform app.fail('PT409', format('빌드 %s이(가) 이미 있습니다.', v_name));
  end if;
  update public.builds set name = v_name, updated_at = now(), updated_by = v_actor where id = p_id;
  perform app.log(v_actor, 'build', p_id::text, 'update', format('빌드 이름 변경: %s → %s', b.name, v_name), v_reason, p_id, null,
    jsonb_build_object('before', b.name, 'after', v_name));
end $$;

-- 빌드 상태 전환 (DESIGN 6.4 표)
create function public.set_build_status(p_id bigint, p_status text, p_reason text default null) returns jsonb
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

create function public.delete_build(p_id bigint) returns void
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
  delete from public.categories where build_id = p_id;
  delete from public.builds where id = p_id;
  perform app.log(v_actor, 'build', p_id::text, 'delete', format('빌드 %s 삭제', b.name), null, p_id, null,
    jsonb_build_object('name', b.name));
end $$;

-- ── 카테고리 ──────────────────────────────────────────────────
create function public.create_category(p_build_id bigint, p_name text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  b public.builds := app.lock_build_for_write(p_build_id, v_actor);
  v_name text := btrim(coalesce(p_name, ''));
  v_id bigint;
begin
  if v_name = '' or char_length(v_name) > 60 then
    perform app.fail('PT422', '카테고리 이름은 1~60자로 입력하세요.');
  end if;
  if exists (select 1 from public.categories where build_id = p_build_id and name = v_name) then
    perform app.fail('PT409', format('카테고리 %s이(가) 이미 있습니다.', v_name));
  end if;
  insert into public.categories (build_id, name, sort_order)
    values (p_build_id, v_name, (select coalesce(max(sort_order), 0) + 1 from public.categories where build_id = p_build_id))
    returning id into v_id;
  perform app.log(v_actor, 'category', v_id::text, 'create', format('%s에 카테고리 %s 생성', b.name, v_name), null, p_build_id);
  return v_id;
end $$;

create function app.lock_category_for_write(p_id bigint, p_actor uuid) returns public.categories
language plpgsql security definer set search_path = '' as $$
declare
  v_bid bigint;
  c public.categories;
begin
  select build_id into v_bid from public.categories where id = p_id;
  if not found then
    perform app.fail('PT404', '카테고리를 찾을 수 없습니다.');
  end if;
  perform app.lock_build_for_write(v_bid, p_actor);
  select * into c from public.categories where id = p_id for update;
  return c;
end $$;

create function public.rename_category(p_id bigint, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  c public.categories := app.lock_category_for_write(p_id, v_actor);
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_name = '' or char_length(v_name) > 60 then
    perform app.fail('PT422', '카테고리 이름은 1~60자로 입력하세요.');
  end if;
  if v_name = c.name then
    return;
  end if;
  if exists (select 1 from public.categories where build_id = c.build_id and name = v_name) then
    perform app.fail('PT409', format('카테고리 %s이(가) 이미 있습니다.', v_name));
  end if;
  update public.categories set name = v_name where id = p_id;
  perform app.log(v_actor, 'category', p_id::text, 'update', format('카테고리 이름 변경: %s → %s', c.name, v_name), null, c.build_id);
end $$;

create function public.delete_category(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  c public.categories := app.lock_category_for_write(p_id, v_actor);
begin
  if exists (select 1 from public.build_items where category_id = p_id) then
    perform app.fail('PT422', '항목이 있는 카테고리는 삭제할 수 없습니다.');
  end if;
  delete from public.categories where id = p_id;
  perform app.log(v_actor, 'category', p_id::text, 'delete', format('카테고리 %s 삭제', c.name), null, c.build_id);
end $$;

create function public.move_category(p_id bigint, p_direction text) returns void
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
  perform app.log(v_actor, 'category', p_id::text, 'move', format('카테고리 %s 순서 변경', c.name), null, c.build_id,
    jsonb_build_object('direction', p_direction));
end $$;

-- ── 반영 항목 ─────────────────────────────────────────────────
create function public.create_item(
  p_build_id bigint, p_category_id bigint, p_title text, p_discipline text default 'common',
  p_kind text default 'feature', p_scope_note text default '', p_document_id bigint default null
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_title text := app.clean_title(p_title);
  b public.builds;
  v_pin bigint;
  v_id bigint;
begin
  perform app.check_item_discipline(p_discipline);
  if p_kind is null or p_kind not in ('feature', 'resource') then
    perform app.fail('PT422', '종류는 feature 또는 resource여야 합니다.');
  end if;
  if p_build_id is not null then
    b := app.lock_build_for_write(p_build_id, v_actor);
    if p_category_id is not null and not exists (
         select 1 from public.categories where id = p_category_id and build_id = p_build_id) then
      perform app.fail('PT422', '카테고리가 이 빌드에 속하지 않습니다.');
    end if;
  elsif p_category_id is not null then
    perform app.fail('PT422', '미배정 항목에는 카테고리를 지정할 수 없습니다.');
  end if;
  if p_document_id is not null then
    select latest_published_rev_id into v_pin from public.documents where id = p_document_id and deleted_at is null;
    if not found then
      perform app.fail('PT404', '기획서를 찾을 수 없습니다.');
    end if;
  end if;
  insert into public.build_items (build_id, category_id, title, discipline, kind, scope_note, document_id, pinned_revision_id,
                                  sort_order, created_by, updated_by)
    values (p_build_id, p_category_id, v_title, p_discipline, p_kind, coalesce(p_scope_note, ''), p_document_id, v_pin,
            (select coalesce(max(sort_order), 0) + 1 from public.build_items
              where build_id is not distinct from p_build_id and category_id is not distinct from p_category_id),
            v_actor, v_actor)
    returning id into v_id;
  perform app.log(v_actor, 'item', v_id::text, 'create',
    format('항목 생성: %s%s', v_title, case when b.name is null then ' (미배정)' else ' → ' || b.name end),
    null, p_build_id, p_document_id,
    (select jsonb_build_object('after', app.item_json(i)) from public.build_items i where i.id = v_id));
  return v_id;
end $$;

create function public.update_item(
  p_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_status text, p_reason text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_title text := app.clean_title(p_title);
  i public.build_items := app.lock_item_for_write(p_id, v_actor);
  v_build_status text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  n public.build_items;
begin
  perform app.check_item_discipline(p_discipline);
  if p_kind is null or p_kind not in ('feature', 'resource') then
    perform app.fail('PT422', '종류는 feature 또는 resource여야 합니다.');
  end if;
  if p_status is null or p_status not in ('todo', 'in_progress', 'done', 'dropped') then
    perform app.fail('PT422', '상태는 todo, in_progress, done, dropped 중 하나여야 합니다. 이관은 이관 기능으로 하세요.');
  end if;
  if i.status = 'carried_over' then
    perform app.fail('PT422', '이관된 항목은 바꿀 수 없습니다. 이관 대상 항목을 수정하세요.');
  end if;
  if p_status = 'done' and i.pinned_revision_id is null then
    perform app.fail('PT422', '확정 버전이 고정되지 않은 항목은 반영 완료로 바꿀 수 없습니다.');
  end if;
  select status into v_build_status from public.builds where id = i.build_id;
  if (p_status = 'dropped' and i.status <> 'dropped')
     or (v_build_status = 'active' and coalesce(p_scope_note, '') <> i.scope_note) then
    v_reason := app.require_reason(p_reason);
  end if;
  update public.build_items
    set title = v_title, discipline = p_discipline, kind = p_kind, scope_note = coalesce(p_scope_note, ''),
        status = p_status, updated_at = now(), updated_by = v_actor
    where id = p_id
    returning * into n;
  if app.item_json(i) = app.item_json(n) then
    return;
  end if;
  perform app.log(v_actor, 'item', p_id::text, case when n.status <> i.status then 'status' else 'update' end,
    case when n.status <> i.status then format('%s 상태 변경: %s → %s', v_title, i.status, n.status)
         else format('%s 수정', v_title) end,
    v_reason, i.build_id, i.document_id,
    jsonb_build_object('before', app.item_json(i), 'after', app.item_json(n)));
end $$;

create function public.move_item(p_id bigint, p_direction text default null, p_category_id bigint default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  i public.build_items := app.lock_item_for_write(p_id, v_actor);
  v_ids bigint[];
begin
  if i.build_id is null then
    perform app.fail('PT422', '미배정 항목은 먼저 빌드에 배정하세요.');
  end if;
  if p_category_id is distinct from i.category_id and p_direction is null then
    if p_category_id is not null and not exists (
         select 1 from public.categories where id = p_category_id and build_id = i.build_id) then
      perform app.fail('PT422', '같은 빌드의 카테고리로만 옮길 수 있습니다. 다른 빌드로는 이관하세요.');
    end if;
    update public.build_items
      set category_id = p_category_id, updated_at = now(), updated_by = v_actor,
          sort_order = (select coalesce(max(sort_order), 0) + 1 from public.build_items
                        where build_id = i.build_id and category_id is not distinct from p_category_id)
      where id = p_id;
    perform app.log(v_actor, 'item', p_id::text, 'move', format('%s 카테고리 이동', i.title), null, i.build_id, i.document_id,
      jsonb_build_object('before', i.category_id, 'after', p_category_id));
    return;
  end if;
  perform app.check_direction(p_direction);
  select array_agg(id order by sort_order, id) into v_ids from public.build_items
    where build_id = i.build_id and category_id is not distinct from i.category_id;
  v_ids := app.swap_order(v_ids, p_id, p_direction);
  if v_ids is null then
    return;
  end if;
  update public.build_items s set sort_order = o.ord::int
    from unnest(v_ids) with ordinality as o(id, ord) where s.id = o.id and s.sort_order <> o.ord::int;
  perform app.log(v_actor, 'item', p_id::text, 'move', format('%s 순서 변경', i.title), null, i.build_id, i.document_id,
    jsonb_build_object('direction', p_direction));
end $$;

-- 미배정 항목을 빌드에 넣기 (같은 항목 id·문서·고정 버전 유지)
create function public.assign_item_to_build(p_item_id bigint, p_build_id bigint, p_category_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  b public.builds := app.lock_build_for_write(p_build_id, v_actor);
  i public.build_items;
begin
  select * into i from public.build_items where id = p_item_id for update;
  if not found then
    perform app.fail('PT404', '반영 항목을 찾을 수 없습니다.');
  end if;
  if i.build_id is not null then
    perform app.fail('PT422', '이미 빌드에 들어 있는 항목입니다. 다른 빌드로는 이관하세요.');
  end if;
  if i.status not in ('todo', 'in_progress') then
    perform app.fail('PT422', '진행 전·진행 중 항목만 빌드에 넣을 수 있습니다.');
  end if;
  if p_category_id is not null and not exists (
       select 1 from public.categories where id = p_category_id and build_id = p_build_id) then
    perform app.fail('PT422', '카테고리가 이 빌드에 속하지 않습니다.');
  end if;
  update public.build_items
    set build_id = p_build_id, category_id = p_category_id, updated_at = now(), updated_by = v_actor,
        sort_order = (select coalesce(max(sort_order), 0) + 1 from public.build_items
                      where build_id = p_build_id and category_id is not distinct from p_category_id)
    where id = p_item_id;
  perform app.log(v_actor, 'item', p_item_id::text, 'assign_build', format('%s → 빌드 %s 배정', i.title, b.name),
    v_reason, p_build_id, i.document_id, jsonb_build_object('build_id', p_build_id, 'category_id', p_category_id));
end $$;

create function public.unassign_item_from_build(p_item_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  i public.build_items := app.lock_item_for_write(p_item_id, v_actor);
  v_build_name text;
begin
  if i.build_id is null then
    return;
  end if;
  if i.status not in ('todo', 'in_progress', 'dropped') then
    perform app.fail('PT422', '반영 완료·이관된 항목은 미배정으로 뺄 수 없습니다.');
  end if;
  select name into v_build_name from public.builds where id = i.build_id;
  update public.build_items
    set build_id = null, category_id = null, status = case when status = 'dropped' then 'todo' else status end,
        updated_at = now(), updated_by = v_actor,
        sort_order = (select coalesce(max(sort_order), 0) + 1 from public.build_items where build_id is null)
    where id = p_item_id;
  perform app.log(v_actor, 'item', p_item_id::text, 'unassign_build', format('%s: 빌드 %s → 미배정', i.title, v_build_name),
    v_reason, i.build_id, i.document_id, jsonb_build_object('before', app.item_json(i)));
end $$;

create function public.delete_item(p_id bigint, p_reason text) returns void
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
  delete from public.build_items where id = p_id;
  perform app.log(v_actor, 'item', p_id::text, 'delete', format('항목 삭제: %s', i.title), v_reason, i.build_id, i.document_id,
    jsonb_build_object('before', app.item_json(i)));
end $$;

-- 기획서 연결: 문서가 연결되지 않은 항목에만 (이미 연결된 항목은 repin·unassign으로 사유와 함께)
create function public.assign_document(p_item_id bigint, p_document_id bigint, p_revision_id bigint default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  i public.build_items := app.lock_item_for_write(p_item_id, v_actor);
  d public.documents;
  v_pin bigint;
  v_version int;
begin
  if i.document_id is not null then
    perform app.fail('PT409', '이미 기획서가 연결된 항목입니다. 버전 변경은 갱신, 문서 교체는 연결 해제 후 다시 연결하세요.');
  end if;
  if i.status not in ('todo', 'in_progress') then
    perform app.fail('PT422', '진행 전·진행 중 항목에만 기획서를 연결할 수 있습니다.');
  end if;
  select * into d from public.documents where id = p_document_id and deleted_at is null;
  if not found then
    perform app.fail('PT404', '기획서를 찾을 수 없습니다.');
  end if;
  v_pin := coalesce(p_revision_id, d.latest_published_rev_id);
  if v_pin is not null then
    select version_no into v_version from public.doc_revisions where id = v_pin and document_id = p_document_id;
    if v_version is null then
      perform app.fail('PT422', '이 기획서의 확정 리비전만 고정할 수 있습니다.');
    end if;
  end if;
  update public.build_items
    set document_id = p_document_id, pinned_revision_id = v_pin, updated_at = now(), updated_by = v_actor
    where id = p_item_id;
  perform app.log(v_actor, 'item', p_item_id::text, 'assign_doc',
    format('%s ← 기획서 %s %s', i.title, d.title, coalesce('v' || v_version, '(확정 버전 없음)')),
    null, i.build_id, p_document_id,
    jsonb_build_object('document_id', p_document_id, 'pinned_revision_id', v_pin, 'pinned_version', v_version));
end $$;

create function public.repin_item(
  p_item_id bigint, p_revision_id bigint, p_expected_revision_id bigint, p_reason text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  i public.build_items := app.lock_item_for_write(p_item_id, v_actor);
  v_from int;
  v_to int;
begin
  if i.document_id is null then
    perform app.fail('PT422', '기획서가 연결되지 않은 항목입니다.');
  end if;
  if i.status = 'carried_over' then
    perform app.fail('PT422', '이관된 항목은 바꿀 수 없습니다.');
  end if;
  if i.pinned_revision_id is distinct from p_expected_revision_id then
    perform app.fail('PT409', '다른 사용자가 먼저 기준 버전을 바꿨습니다. 화면을 새로 고치세요.',
      jsonb_build_object('pinned_revision_id', i.pinned_revision_id));
  end if;
  if p_revision_id is not distinct from i.pinned_revision_id then
    return;
  end if;
  select version_no into v_to from public.doc_revisions where id = p_revision_id and document_id = i.document_id;
  if v_to is null then
    perform app.fail('PT422', '이 기획서의 확정 리비전만 고정할 수 있습니다.');
  end if;
  select version_no into v_from from public.doc_revisions where id = i.pinned_revision_id;
  update public.build_items set pinned_revision_id = p_revision_id, updated_at = now(), updated_by = v_actor where id = p_item_id;
  perform app.log(v_actor, 'item', p_item_id::text, 'repin',
    format('%s: 기준 버전 %s → v%s', i.title, coalesce('v' || v_from, '없음'), v_to), v_reason, i.build_id, i.document_id,
    jsonb_build_object('from_revision_id', i.pinned_revision_id, 'from_version', v_from,
                       'to_revision_id', p_revision_id, 'to_version', v_to));
end $$;

create function public.unassign_document(p_item_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  i public.build_items := app.lock_item_for_write(p_item_id, v_actor);
begin
  if i.document_id is null then
    return;
  end if;
  if i.status not in ('todo', 'in_progress', 'dropped') then
    perform app.fail('PT422', '반영 완료·이관된 항목의 기획서 연결은 해제할 수 없습니다.');
  end if;
  update public.build_items
    set document_id = null, pinned_revision_id = null, updated_at = now(), updated_by = v_actor
    where id = p_item_id;
  perform app.log(v_actor, 'item', p_item_id::text, 'unassign_doc', format('%s: 기획서 연결 해제', i.title), v_reason,
    i.build_id, i.document_id, jsonb_build_object('before', app.item_json(i)));
end $$;

-- 이관 (DESIGN 6.3)
create function public.carry_over_items(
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

  perform app.log(v_actor, 'build', p_source_build_id::text, 'carry_over',
    format('빌드 %s → %s 이관 %s건', v_src.name, v_dst.name, v_count), v_reason, p_source_build_id, null,
    jsonb_build_object('direction', 'out', 'target_build_id', p_target_build_id, 'items', v_map, 'repin_latest', p_repin_latest));
  perform app.log(v_actor, 'build', p_target_build_id::text, 'carry_over',
    format('빌드 %s ← %s 이관 %s건', v_dst.name, v_src.name, v_count), v_reason, p_target_build_id, null,
    jsonb_build_object('direction', 'in', 'source_build_id', p_source_build_id, 'items', v_map, 'repin_latest', p_repin_latest));
  return v_map;
end $$;
