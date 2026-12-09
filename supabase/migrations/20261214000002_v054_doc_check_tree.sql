-- v0.5.4: 상위 기획서(폴더) 확인 시 하위 전체를 한 번에 확인·해제, 그리고 되돌리기
-- set_doc_check_tree: 기획서와 그 아래 모든 하위(손자까지, 삭제된 것 제외)의 내 체크를 한 트랜잭션에서 켜거나 끈다.
--   켜면 각 기획서의 지금 원본 리비전·확정 리비전으로 기록하므로 "수정됨"이던 하위도 최신 확인이 된다.
--   반환의 previous는 바꾸기 전 내 체크 상태이고, 앱은 이것을 restore_doc_checks에 넘겨 실행 취소한다.
-- restore_doc_checks: 내 체크 행을 previous 상태로 되돌린다. 리비전은 그 기획서의 것만 받는다.
-- 기존 set_doc_check·v_doc_checks는 그대로라 0.5.3 앱도 동작한다.

create function app.set_doc_check_tree__core(p_document_id bigint, p_checked boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_human();
  v_ids bigint[];
  v_prev jsonb;
  v_at timestamptz := now();
begin
  if not app.is_member() then perform app.fail('PT403', '회원만 사용할 수 있습니다.'); end if;
  if exists (select 1 from public.profiles where id = uid and is_ai) then
    perform app.fail('PT403', '사람 계정에서만 사용할 수 있습니다.', jsonb_build_object('reason', 'human_only'));
  end if;
  if p_document_id is null or p_document_id <= 0 or p_checked is null then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  with recursive t(id) as (
    select d.id from public.documents d where d.id = p_document_id and d.deleted_at is null
    union
    select c.id from public.documents c join t on c.parent_id = t.id where c.deleted_at is null
  ) select coalesce(array_agg(id order by id), '{}') into v_ids from t;
  if cardinality(v_ids) = 0 then perform app.fail('PT404', '기획서를 찾을 수 없습니다.'); end if;
  if cardinality(v_ids) > 5000 then perform app.fail('PT422', '하위 기획서가 너무 많습니다.'); end if;
  -- 잠금 순서: documents를 ID 순서로
  perform 1 from public.documents where id = any(v_ids) order by id for share;

  select coalesce(jsonb_agg(jsonb_build_object(
      'document_id', x.id, 'checked', c.user_id is not null, 'checked_at', c.checked_at,
      'head_rev_id', c.head_rev_id, 'published_rev_id', c.published_rev_id) order by x.id), '[]'::jsonb)
    into v_prev
  from unnest(v_ids) as x(id)
  left join public.doc_checks c on c.document_id = x.id and c.user_id = uid;

  if p_checked then
    insert into public.doc_checks (user_id, document_id, checked_at, head_rev_id, published_rev_id)
    select uid, d.id, v_at, d.head_rev_id, d.latest_published_rev_id
    from public.documents d where d.id = any(v_ids) and d.deleted_at is null
    order by d.id
    on conflict (user_id, document_id) do update
      set checked_at = excluded.checked_at, head_rev_id = excluded.head_rev_id, published_rev_id = excluded.published_rev_id;
  else
    delete from public.doc_checks where user_id = uid and document_id = any(v_ids);
  end if;
  return jsonb_build_object('checked', p_checked, 'checked_at', case when p_checked then v_at end,
    'count', cardinality(v_ids), 'previous', v_prev);
end $$;
revoke execute on function app.set_doc_check_tree__core(bigint, boolean) from public, anon, authenticated, service_role;

-- p_rows: [{document_id, checked, checked_at, head_rev_id, published_rev_id}, …] (set_doc_check_tree의 previous)
create function app.restore_doc_checks__core(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_human();
  r record;
  n int := 0;
begin
  if not app.is_member() then perform app.fail('PT403', '회원만 사용할 수 있습니다.'); end if;
  if exists (select 1 from public.profiles where id = uid and is_ai) then
    perform app.fail('PT403', '사람 계정에서만 사용할 수 있습니다.', jsonb_build_object('reason', 'human_only'));
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5000 then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  if exists (select 1 from jsonb_array_elements(p_rows) e
      where jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'document_id') <> 'number' or jsonb_typeof(e->'checked') <> 'boolean'
        or ((e->>'checked')::boolean and (jsonb_typeof(e->'head_rev_id') <> 'number' or jsonb_typeof(e->'checked_at') <> 'string'))) then
    perform app.fail('PT422', '요청 형식이 올바르지 않습니다.');
  end if;
  -- 잠금 순서: documents를 ID 순서로
  perform 1 from public.documents
  where id in (select (e->>'document_id')::bigint from jsonb_array_elements(p_rows) e) order by id for share;

  for r in
    select distinct on ((e->>'document_id')::bigint)
      (e->>'document_id')::bigint as doc_id, (e->>'checked')::boolean as checked,
      (e->>'checked_at')::timestamptz as checked_at,
      (e->>'head_rev_id')::bigint as head_rev_id, (e->>'published_rev_id')::bigint as published_rev_id
    from jsonb_array_elements(p_rows) e
    order by (e->>'document_id')::bigint
  loop
    if not exists (select 1 from public.documents where id = r.doc_id and deleted_at is null) then
      perform app.fail('PT404', '기획서를 찾을 수 없습니다.');
    end if;
    if not r.checked then
      delete from public.doc_checks where user_id = uid and document_id = r.doc_id;
    else
      if r.checked_at > now()
        or not exists (select 1 from public.doc_revisions where id = r.head_rev_id and document_id = r.doc_id)
        or (r.published_rev_id is not null and not exists (
          select 1 from public.doc_revisions where id = r.published_rev_id and document_id = r.doc_id and version_no is not null)) then
        perform app.fail('PT422', '되돌릴 확인 상태가 올바르지 않습니다.');
      end if;
      insert into public.doc_checks (user_id, document_id, checked_at, head_rev_id, published_rev_id)
      values (uid, r.doc_id, r.checked_at, r.head_rev_id, r.published_rev_id)
      on conflict (user_id, document_id) do update
        set checked_at = excluded.checked_at, head_rev_id = excluded.head_rev_id, published_rev_id = excluded.published_rev_id;
    end if;
    n := n + 1;
  end loop;
  return jsonb_build_object('restored', n);
end $$;
revoke execute on function app.restore_doc_checks__core(jsonb) from public, anon, authenticated, service_role;

-- AI 게이트 래퍼 (gen-gate-wrappers.mjs와 같은 형태, 20261214000001과 같이 직접 둔다)
insert into app.pt_ops (op, cap, is_write) values ('set_doc_check_tree', 'ack', true), ('restore_doc_checks', 'ack', true);
create function public.set_doc_check_tree(p_document_id bigint, p_checked boolean) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('set_doc_check_tree');
  v_result := app.set_doc_check_tree__core(p_document_id, p_checked);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.set_doc_check_tree(bigint, boolean) from public;
grant execute on function public.set_doc_check_tree(bigint, boolean) to authenticated, service_role;

create function public.restore_doc_checks(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('restore_doc_checks');
  v_result := app.restore_doc_checks__core(p_rows);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.restore_doc_checks(jsonb) from public;
grant execute on function public.restore_doc_checks(jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
