-- DESIGN-v2 6.4: 드래그 정렬 RPC (레인 B)

create function public.reorder_categories(p_build_id bigint, p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_cur bigint[];
  v_in bigint[];
begin
  perform app.lock_build_for_write(p_build_id, v_actor);
  if p_ids is null or exists (select 1 from unnest(p_ids) x where x is null) then
    perform app.fail('PT422', '정렬할 카테고리 목록이 올바르지 않습니다.');
  end if;

  select coalesce(array_agg(id order by id), '{}') into v_cur
  from public.categories where build_id = p_build_id;
  select coalesce(array_agg(distinct x order by x), '{}') into v_in
  from unnest(p_ids) x;

  if cardinality(v_in) <> cardinality(p_ids) or v_in is distinct from v_cur then
    perform app.fail('PT409', '카테고리 목록이 변경되었습니다. 새로 고침 후 다시 정렬하세요.');
  end if;

  update public.categories c
    set sort_order = o.ord
    from unnest(p_ids) with ordinality as o(id, ord)
    where c.id = o.id and c.build_id = p_build_id;

  perform app.log(v_actor, 'build', p_build_id::text, 'reorder', '카테고리 순서 변경', null, p_build_id, null,
    jsonb_build_object('target', 'categories', 'ids', to_jsonb(p_ids)));
end $$;

create function public.reorder_items(p_build_id bigint, p_category_id bigint, p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_cur bigint[];
  v_in bigint[];
begin
  if p_build_id is not null then
    perform app.lock_build_for_write(p_build_id, v_actor);
  end if;
  if p_ids is null or exists (select 1 from unnest(p_ids) x where x is null) then
    perform app.fail('PT422', '정렬할 항목 목록이 올바르지 않습니다.');
  end if;

  select coalesce(array_agg(id order by id), '{}') into v_cur
  from public.build_items
  where build_id is not distinct from p_build_id and category_id is not distinct from p_category_id;
  select coalesce(array_agg(distinct x order by x), '{}') into v_in
  from unnest(p_ids) x;

  if cardinality(v_in) <> cardinality(p_ids) or v_in is distinct from v_cur then
    perform app.fail('PT409', '항목 목록이 변경되었습니다. 새로 고침 후 다시 정렬하세요.');
  end if;

  update public.build_items i
    set sort_order = o.ord, updated_at = now(), updated_by = v_actor
    from unnest(p_ids) with ordinality as o(id, ord)
    where i.id = o.id;

  perform app.log(v_actor, 'build', coalesce(p_build_id, 0)::text, 'reorder', '항목 순서 변경', null, p_build_id, null,
    jsonb_build_object('target', 'items', 'category_id', p_category_id, 'ids', to_jsonb(p_ids)));
end $$;

create function public.reorder_documents(p_parent_id bigint, p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_cur bigint[];
  v_in bigint[];
begin
  if p_ids is null or exists (select 1 from unnest(p_ids) x where x is null) then
    perform app.fail('PT422', '정렬할 기획서 목록이 올바르지 않습니다.');
  end if;

  perform pg_advisory_xact_lock(hashtext('doc_parent:' || coalesce(p_parent_id, 0)::text));

  select coalesce(array_agg(id order by id), '{}') into v_cur
  from public.documents
  where parent_id is not distinct from p_parent_id and deleted_at is null;
  select coalesce(array_agg(distinct x order by x), '{}') into v_in
  from unnest(p_ids) x;

  if cardinality(v_in) <> cardinality(p_ids) or v_in is distinct from v_cur then
    perform app.fail('PT409', '기획서 목록이 변경되었습니다. 새로 고침 후 다시 정렬하세요.');
  end if;

  update public.documents d
    set sort_order = o.ord
    from unnest(p_ids) with ordinality as o(id, ord)
    where d.id = o.id;

  perform app.log(v_actor, 'document', coalesce(p_parent_id, 0)::text, 'reorder', '기획서 순서 변경', null, null, p_parent_id,
    jsonb_build_object('target', 'documents', 'parent_id', p_parent_id, 'ids', to_jsonb(p_ids)));
end $$;

revoke execute on function
  public.reorder_categories(bigint, bigint[]),
  public.reorder_items(bigint, bigint, bigint[]),
  public.reorder_documents(bigint, bigint[])
  from public, anon;

grant execute on function
  public.reorder_categories(bigint, bigint[]),
  public.reorder_items(bigint, bigint, bigint[]),
  public.reorder_documents(bigint, bigint[])
  to authenticated;

notify pgrst, 'reload schema';
