-- v0.3: 연관이 있어도 지우는 삭제(*_v2)와 삭제 영향 조회.
-- 기존 delete_* RPC는 시그니처와 거부 규칙을 그대로 둔다(구버전 앱 호환).
-- 관리자: 권한·상태·동결 규칙과 연관 때문에 막히지 않는다. 연관 링크·참조는 끊는다.
-- 관리자가 아닌 사람: 지금 권한 규칙(작성자·상태·동결)은 유지하고, 연관 때문에만 막히지 않는다.
-- 리비전과 이력은 지우지 않는다(불변). 기획서는 소프트 삭제다.

-- ── 강제 모드 ────────────────────────────────────────────────
-- 아래 *_v2 함수 안에서만 켜고 끝나면 끈다. 클라이언트는 set_config를 호출할 수 없다(PostgREST 비노출).
create function app.force_mode() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('app.force_delete', true), '') = 'on'
$$;

create function app.set_force_mode(p_on boolean) returns void
language sql set search_path = '' as $$
  select set_config('app.force_delete', case when p_on then 'on' else 'off' end, true)
$$;

create or replace function app.trg_frozen_build_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_ids bigint[];
  v_name text;
begin
  if app.force_mode() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    v_ids := array[new.build_id];
  elsif tg_op = 'DELETE' then
    v_ids := array[old.build_id];
  else
    v_ids := array[old.build_id, new.build_id];
  end if;
  select b.name into v_name from public.builds b
  where b.id = any (v_ids) and b.status in ('done', 'archived') limit 1;
  if v_name is not null then
    raise exception using errcode = 'PT422',
      message = format('빌드 %s은(는) 완료·보관 상태라 항목과 카테고리를 바꿀 수 없습니다.', v_name);
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end $$;

-- 항목 하나를 지울 때의 연관 정리(호출자가 빌드·항목을 잠근 뒤 부른다).
create function app.detach_item(p_item public.build_items, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_succ bigint[];
begin
  -- 이 항목에서 이관된 항목의 출처 표시를 끊는다(다른 빌드에 있어도)
  select coalesce(array_agg(id order by id), '{}') into v_succ from public.build_items where carried_from_item_id = p_item.id;
  update public.build_items set carried_from_item_id = null where carried_from_item_id = p_item.id;
  perform app.on_item_deleting(p_item.id);
  return jsonb_build_object('carried_to', to_jsonb(v_succ));
end $$;

-- ── 삭제 영향 조회(확인 창 안내용) ────────────────────────────
-- doc_links·acks는 클라이언트가 직접 읽지 못하므로 DEFINER로 세되, 멤버 확인 후 개수와 제목 5개만 돌려준다.
create function public.get_delete_impact(p_type text, p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb := '{}'::jsonb;
begin
  if not app.is_member() then return null; end if;
  if p_type = 'document' then
    v := jsonb_build_object(
      'items', (select count(*) from public.build_items where document_id = p_id),
      'item_titles', (select coalesce(jsonb_agg(t), '[]') from (select i.title || ' (Build ' || coalesce(b.name, '미배정') || ')' as t
        from public.build_items i left join public.builds b on b.id = i.build_id where i.document_id = p_id order by i.id limit 5) s),
      'frozen_items', (select count(*) from public.build_items i join public.builds b on b.id = i.build_id
        where i.document_id = p_id and (b.status in ('done', 'archived') or i.status = 'done')),
      'issue_links', (select count(*) from public.issue_spec_links where document_id = p_id),
      'children', (select count(*) from public.documents where parent_id = p_id and deleted_at is null),
      'published_versions', (select count(*) from public.doc_revisions where document_id = p_id and version_no is not null),
      'backlinks', (select count(distinct r.document_id) from public.doc_links l join public.doc_revisions r on r.id = l.revision_id
        join public.documents d on d.id = r.document_id
        where l.target_type = 'document' and l.target_id = p_id and r.document_id <> p_id and d.deleted_at is null
          and (r.id = d.head_rev_id or r.id = d.latest_published_rev_id)),
      'comments', (select count(*) from public.comments c join public.doc_revisions r on r.id = c.target_id
        where c.target_type = 'revision' and r.document_id = p_id and c.deleted_at is null));
  elsif p_type = 'item' then
    v := jsonb_build_object(
      'issues', (select count(*) from public.issues where item_id = p_id and deleted_at is null),
      'carried', (select count(*) from public.build_items where carried_from_item_id = p_id)
        + (select count(*) from public.build_items where id = p_id and carried_from_item_id is not null),
      'acks', (select count(*) from public.acks where item_id = p_id),
      'comments', (select count(*) from public.comments where target_type = 'item' and target_id = p_id and deleted_at is null),
      'pinned', (select count(*) from public.build_items where id = p_id and pinned_revision_id is not null));
  elsif p_type = 'build' then
    v := jsonb_build_object(
      'items', (select count(*) from public.build_items where build_id = p_id),
      'categories', (select count(*) from public.categories where build_id = p_id),
      'issues', (select count(*) from public.issues where build_id = p_id and deleted_at is null),
      'carried', (select count(*) from public.build_items x join public.build_items i on i.id = x.carried_from_item_id
        where i.build_id = p_id and x.build_id is distinct from p_id),
      'events', (select count(*) from public.calendar_events where build_id = p_id),
      'status', (select status from public.builds where id = p_id));
  elsif p_type = 'category' then
    v := jsonb_build_object('items', (select count(*) from public.build_items where category_id = p_id));
  elsif p_type = 'issue' then
    v := jsonb_build_object(
      'spec_links', (select count(*) from public.issue_spec_links where issue_id = p_id),
      'comments', (select count(*) from public.comments where target_type = 'issue' and target_id = p_id and deleted_at is null),
      'watchers', (select count(*) from public.issue_watchers where issue_id = p_id));
  else
    raise exception using errcode = 'PT422', message = '알 수 없는 대상입니다.';
  end if;
  return v;
end $$;

-- ── 기획서 ───────────────────────────────────────────────────
-- 관리자 또는 작성자(editor). 연결 항목은 끊고(완료·보관 빌드와 완료 항목의 고정은 기록이라 유지),
-- 이슈의 기획서 연결을 지우고, 하위 기획서는 한 단계 위로 옮긴 뒤 소프트 삭제한다.
create function public.delete_document_v2(p_id bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  v_admin boolean := app.is_admin(v_actor);
  d public.documents;
  v_items bigint[];
  v_kept bigint[];
  v_children bigint[];
  v_links int;
begin
  -- 잠금 순서: builds → build_items → issues → documents
  perform 1 from public.builds b where b.id in (select build_id from public.build_items where document_id = p_id)
    order by b.id for update;
  perform 1 from public.build_items where document_id = p_id order by id for update;
  perform 1 from public.issues where id in (select issue_id from public.issue_spec_links where document_id = p_id)
    order by id for update;
  select * into d from public.documents where id = p_id for update;
  if not found then perform app.fail('PT404', '기획서를 찾을 수 없습니다.'); end if;
  if d.deleted_at is not null then
    return jsonb_build_object('already', true);
  end if;
  if not v_admin and d.created_by <> v_actor then
    perform app.fail('PT403', '본인이 만든 기획서만 삭제할 수 있습니다.');
  end if;

  select coalesce(array_agg(i.id order by i.id), '{}') into v_kept
  from public.build_items i left join public.builds b on b.id = i.build_id
  where i.document_id = p_id and (b.status in ('done', 'archived') or i.status = 'done');
  select coalesce(array_agg(i.id order by i.id), '{}') into v_items
  from public.build_items i where i.document_id = p_id and not (i.id = any (v_kept));
  update public.build_items set document_id = null, pinned_revision_id = null, updated_at = now(), updated_by = v_actor
    where id = any (v_items);

  with del as (delete from public.issue_spec_links where document_id = p_id returning issue_id)
    select count(*) into v_links from del;
  delete from public.edit_leases where document_id = p_id;

  select coalesce(array_agg(id order by id), '{}') into v_children
  from public.documents where parent_id = p_id and deleted_at is null;
  update public.documents set parent_id = d.parent_id where parent_id = p_id;

  update public.documents set deleted_at = now(), deleted_by = v_actor, assignee_id = null where id = p_id;
  perform app.log(v_actor, 'document', p_id::text, 'delete', format('기획서 삭제: %s', d.title), v_reason, null, p_id,
    jsonb_build_object('force', true, 'unlinked_items', to_jsonb(v_items), 'kept_pins', to_jsonb(v_kept),
      'issue_links_removed', v_links, 'moved_children', to_jsonb(v_children)));
  return jsonb_build_object('unlinked_items', cardinality(v_items), 'kept_pins', cardinality(v_kept),
    'issue_links_removed', v_links, 'moved_children', cardinality(v_children));
end $$;

-- ── 반영 항목 ─────────────────────────────────────────────────
-- 관리자: 상태·동결과 상관없이 지운다. editor: 기존 규칙(쓸 수 있는 빌드, todo/dropped)을 지키되 이관 연결은 끊고 지운다.
create function public.delete_item_v2(p_id bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  v_admin boolean := app.is_admin(v_actor);
  v_bid bigint;
  i public.build_items;
  v_detail jsonb;
begin
  if v_admin then
    select build_id into v_bid from public.build_items where id = p_id;
    if not found then perform app.fail('PT404', '반영 항목을 찾을 수 없습니다.'); end if;
    if v_bid is not null then perform 1 from public.builds where id = v_bid for update; end if;
    select * into i from public.build_items where id = p_id for update;
    if i.build_id is distinct from v_bid then
      perform app.fail('PT409', '다른 사용자가 이 항목을 동시에 옮겼습니다. 화면을 새로 고치고 다시 시도하세요.');
    end if;
  else
    i := app.lock_item_for_write(p_id, v_actor);
    if i.status not in ('todo', 'dropped') then
      perform app.fail('PT422', '진행 전이거나 제외된 항목만 삭제할 수 있습니다. 그 외에는 제외(dropped)로 바꾸거나 관리자에게 요청하세요.');
    end if;
  end if;
  perform app.set_force_mode(true);
  v_detail := app.detach_item(i, v_actor);
  delete from public.build_items where id = p_id;
  perform app.set_force_mode(false);
  perform app.log(v_actor, 'item', p_id::text, 'delete', format('항목 삭제: %s', i.title), v_reason, i.build_id, i.document_id,
    jsonb_build_object('before', app.item_json(i), 'force', true) || v_detail);
  return v_detail;
end $$;

-- ── 카테고리 ─────────────────────────────────────────────────
-- 항목은 "카테고리 없음"으로 옮긴다. 관리자는 동결 빌드도 통과.
create function public.delete_category_v2(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_admin boolean := app.is_admin(v_actor);
  c public.categories;
  v_bid bigint;
  v_moved int;
begin
  if v_admin then
    select build_id into v_bid from public.categories where id = p_id;
    if not found then perform app.fail('PT404', '카테고리를 찾을 수 없습니다.'); end if;
    perform 1 from public.builds where id = v_bid for update;
    select * into c from public.categories where id = p_id for update;
    perform app.set_force_mode(true);
  else
    c := app.lock_category_for_write(p_id, v_actor);
  end if;
  with u as (update public.build_items set category_id = null, updated_at = now(), updated_by = v_actor
    where category_id = p_id returning 1) select count(*) into v_moved from u;
  delete from public.categories where id = p_id;
  perform app.set_force_mode(false);
  perform app.log(v_actor, 'category', p_id::text, 'delete', format('카테고리 %s 삭제', c.name), null, c.build_id, null,
    jsonb_build_object('force', true, 'moved_items', v_moved));
  return jsonb_build_object('moved_items', v_moved);
end $$;

-- ── 빌드(관리자) ──────────────────────────────────────────────
-- 상태·완료 이력과 상관없이 지운다. 이슈는 백로그로 옮기고, 항목·카테고리는 지우고, 다른 빌드로 이관된 항목의 출처 표시는 끊는다.
create function public.delete_build_v2(p_id bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_reason text := app.require_reason(p_reason);
  b public.builds;
  it public.build_items;
  v_items int := 0;
  v_issues int := 0;
begin
  select * into b from public.builds where id = p_id for update;
  if not found then perform app.fail('PT404', '빌드를 찾을 수 없습니다.'); end if;
  perform 1 from public.build_items where build_id = p_id order by id for update;
  perform 1 from public.issues where build_id = p_id order by id for update;
  perform app.set_force_mode(true);
  with u as (
    update public.issues set build_id = null, item_id = null, version = version + 1, updated_at = now(), updated_by = v_actor
    where build_id = p_id returning 1
  ) select count(*) into v_issues from u;
  for it in select * from public.build_items where build_id = p_id order by id loop
    update public.build_items set carried_from_item_id = null where carried_from_item_id = it.id;
  end loop;
  update public.build_items set carried_from_item_id = null where build_id = p_id;
  with d as (delete from public.build_items where build_id = p_id returning 1) select count(*) into v_items from d;
  delete from public.categories where build_id = p_id;
  update public.calendar_events set build_id = null where build_id = p_id;
  delete from public.builds where id = p_id;
  perform app.set_force_mode(false);
  perform app.log(v_actor, 'build', p_id::text, 'delete', format('빌드 %s 삭제', b.name), v_reason, p_id, null,
    jsonb_build_object('name', b.name, 'force', true, 'status', b.status, 'deleted_items', v_items, 'issues_to_backlog', v_issues));
  return jsonb_build_object('deleted_items', v_items, 'issues_to_backlog', v_issues);
end $$;

-- ── 이슈 ─────────────────────────────────────────────────────
-- 관리자: 동결 빌드·버전과 상관없이 소프트 삭제. 그 외는 delete_issue와 같은 권한(뷰어는 본인 보고 todo만).
create function public.delete_issue_v2(p_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_role text := app.my_role();
  v_reason text := app.require_reason(p_reason);
  i public.issues;
  v_bid bigint;
  v_aud uuid[];
begin
  if app.is_admin(v_actor) then
    select build_id into v_bid from public.issues where id = p_id;
    if not found then perform app.fail('PT404', '이슈를 찾을 수 없습니다.'); end if;
    if v_bid is not null then perform 1 from public.builds where id = v_bid for update; end if;
    select * into i from public.issues where id = p_id for update;
    if i.deleted_at is not null then return; end if;
  else
    i := app.lock_issue_for_write(p_id, v_actor);
    if v_role = 'viewer' and not (v_actor = i.reporter_id and i.status = 'todo') then
      perform app.fail('PT403', '뷰어는 본인이 보고한 할 일(todo) 이슈만 삭제할 수 있습니다.');
    end if;
  end if;
  perform app.set_force_mode(true);
  update public.issues set deleted_at = now(), version = version + 1, updated_at = now(), updated_by = v_actor where id = p_id;
  perform app.set_force_mode(false);
  v_aud := app.issue_audience(p_id);
  perform app.log(v_actor, 'issue', p_id::text, 'issue_delete',
    format('ISSUE-%s 삭제: %s', p_id, i.title), v_reason, i.build_id, null,
    jsonb_build_object('before', app.issue_summary_json(i), 'after', null, 'force', true, 'audience', to_jsonb(v_aud)));
end $$;

-- ── 권한 ─────────────────────────────────────────────────────
revoke execute on function app.force_mode(), app.set_force_mode(boolean), app.detach_item(public.build_items, uuid)
  from public, anon, authenticated;
revoke execute on function public.get_delete_impact(text, bigint), public.delete_document_v2(bigint, text),
  public.delete_item_v2(bigint, text), public.delete_category_v2(bigint), public.delete_build_v2(bigint, text),
  public.delete_issue_v2(bigint, text) from public, anon;
grant execute on function public.get_delete_impact(text, bigint), public.delete_document_v2(bigint, text),
  public.delete_item_v2(bigint, text), public.delete_category_v2(bigint), public.delete_build_v2(bigint, text),
  public.delete_issue_v2(bigint, text) to authenticated;

notify pgrst, 'reload schema';
