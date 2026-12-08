-- DESIGN-v2 8장: 디자인 캔버스 훅, 편집 임대 RPC, 전역 캔버스 예산, search 확장 (레인 B)

-- ── 캔버스 콘텐츠 검증 훅 (PoC 권고 반영: 5,000 요소 = 2.46MiB → 원문 상한 3MiB + 전역 150MB 압축 예산) ──
create or replace function app.validate_content(p_kind text, p_content text) returns void
language plpgsql immutable set search_path = '' as $$
declare
  v_j jsonb;
  v_el jsonb;
  v_files jsonb;
  v_val text;
  v_file_count int;
begin
  if p_kind = 'markdown' then
    if p_content is null or octet_length(p_content) > 1048576 then
      perform app.fail('PT422', '본문은 1MiB 이하로 작성하세요.');
    end if;
    return;
  end if;

  if p_kind <> 'canvas' then
    perform app.fail('PT422', '지원하지 않는 문서 종류입니다.');
  end if;

  if p_content is null or octet_length(p_content) > 3145728 then
    perform app.fail('PT422', '캔버스 장면은 3MiB 이하로 저장하세요.');
  end if;

  if p_content ~* 'data:[a-z0-9.+-]+/[a-z0-9.+-]+;base64,' then
    perform app.fail('PT422', '캔버스 장면에는 data URL을 직접 포함할 수 없습니다. 첨부(att:)를 사용하세요.');
  end if;

  begin
    v_j := p_content::jsonb;
  exception when others then
    perform app.fail('PT422', '캔버스 장면은 올바른 JSON이어야 합니다.');
  end;

  if jsonb_typeof(v_j) <> 'object'
     or (v_j->>'pt_schema') is distinct from '1'
     or (v_j->>'type') is distinct from 'excalidraw' then
    perform app.fail('PT422', '지원하는 캔버스 스키마(pt_schema=1, excalidraw)가 아닙니다.');
  end if;

  if v_j ? 'files' and jsonb_typeof(v_j->'files') = 'object'
     and exists (select 1 from jsonb_object_keys(v_j->'files') limit 1) then
    perform app.fail('PT422', '캔버스 장면에 인라인 files를 포함할 수 없습니다.');
  end if;

  if not (v_j ? 'elements') or jsonb_typeof(v_j->'elements') <> 'array' then
    perform app.fail('PT422', '캔버스 elements 배열이 필요합니다.');
  end if;

  if jsonb_array_length(v_j->'elements') > 5000 then
    perform app.fail('PT422', '캔버스 요소는 최대 5,000개까지 저장할 수 있습니다.');
  end if;

  for v_el in select * from jsonb_array_elements(v_j->'elements') loop
    if jsonb_typeof(v_el) <> 'object' then
      perform app.fail('PT422', '캔버스 요소 형식이 올바르지 않습니다.');
    end if;
    if coalesce((v_el->>'isDeleted')::boolean, false) then
      perform app.fail('PT422', '삭제된(isDeleted) 요소는 저장 전에 정리해야 합니다.');
    end if;
    if coalesce(v_el->>'type', '') not in (
      'rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw', 'text', 'image', 'frame'
    ) then
      perform app.fail('PT422', format('허용되지 않는 캔버스 요소 유형입니다: %s', coalesce(v_el->>'type', 'unknown')));
    end if;
  end loop;

  v_files := coalesce(v_j->'pt_files', '{}'::jsonb);
  if jsonb_typeof(v_files) <> 'object' then
    perform app.fail('PT422', 'pt_files는 객체여야 합니다.');
  end if;

  v_file_count := 0;
  for v_val in select value from jsonb_each_text(v_files) loop
    v_file_count := v_file_count + 1;
    if v_file_count > 20 then
      perform app.fail('PT422', '캔버스 첨부 이미지는 최대 20장까지 포함할 수 있습니다.');
    end if;
    if v_val !~ '^att:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      perform app.fail('PT422', format('pt_files 값이 att:<uuid> 형식이 아닙니다: %s', v_val));
    end if;
  end loop;
end $$;

-- ── 첨부 참조 훅: 캔버스는 pt_files 값만 추출 (텍스트 오탐 방지) ──
create or replace function app.attachment_refs(p_kind text, p_content text) returns uuid[]
language plpgsql immutable set search_path = '' as $$
declare
  v_j jsonb;
begin
  if p_kind = 'markdown' then
    return app.attachment_refs(p_content);
  end if;
  if p_kind = 'canvas' then
    begin
      v_j := p_content::jsonb;
    exception when others then
      return '{}'::uuid[];
    end;
    return coalesce((
      select array_agg(distinct substring(v from 5)::uuid)
      from jsonb_each_text(coalesce(v_j->'pt_files', '{}'::jsonb)) as e(k, v)
      where v ~ '^att:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ), '{}'::uuid[]);
  end if;
  return '{}'::uuid[];
end $$;

-- ── 검색 텍스트 추출 훅: 캔버스 텍스트 요소만 추출 ───────────────
create or replace function app.extract_search_text(p_kind text, p_content text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_j jsonb;
  v_text text;
begin
  if p_kind <> 'canvas' then
    return null;
  end if;
  begin
    v_j := p_content::jsonb;
  exception when others then
    return '';
  end;
  select left(coalesce(string_agg(btrim(el->>'text'), E'\n'), ''), 100000) into v_text
  from jsonb_array_elements(coalesce(v_j->'elements', '[]'::jsonb)) el
  where el->>'type' = 'text'
    and not coalesce((el->>'isDeleted')::boolean, false)
    and btrim(coalesce(el->>'text', '')) <> '';
  return coalesce(v_text, '');
end $$;

-- ── 확정 검사 훅: 확정본에서 버전 없는 캔버스 참조(DOC-n) 거부 ────
create or replace function app.check_publish(p_revision_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_kind text;
  v_content text;
  v_doc_id bigint;
  v_ver int;
begin
  select d.kind, r.content into v_kind, v_content
  from public.doc_revisions r
  join public.documents d on d.id = r.document_id
  where r.id = p_revision_id;

  if v_kind <> 'markdown' or v_content is null then
    return;
  end if;

  -- DOC-n 뒤에 @v<숫자>가 붙지 않은 참조 중 대상이 canvas인 것을 찾는다
  select d.id, lp.version_no into v_doc_id, v_ver
  from regexp_matches(v_content, '(?<![A-Za-z0-9_@])DOC-([1-9][0-9]{0,17})(?!@v[1-9][0-9]{0,8})(?![0-9])', 'g') as m
  join public.documents d on d.id = m[1]::bigint
  left join public.doc_revisions lp on lp.id = d.latest_published_rev_id
  where d.kind = 'canvas'
  limit 1;

  if v_doc_id is not null then
    perform app.fail('PT422',
      format('확정본에서는 캔버스 참조에 버전을 고정해야 합니다: DOC-%s → DOC-%s@v%s',
        v_doc_id, v_doc_id, coalesce(v_ver, 1)));
  end if;
end $$;

-- ── 편집 임대 읽기 정책 및 뷰 (token 열은 노출하지 않음) ──────────
create policy members_read on public.edit_leases for select to authenticated using ((select app.is_member()));
grant select (document_id, generation, user_id, client_label, acquired_at, renewed_at, expires_at) on public.edit_leases to authenticated;

create or replace view public.v_edit_leases with (security_invoker = true) as
select
  l.document_id, l.generation, l.user_id, l.client_label,
  l.acquired_at, l.renewed_at, l.expires_at,
  (l.expires_at > now()) as is_active,
  p.display_name as holder_name
from public.edit_leases l
left join public.profiles p on p.id = l.user_id;

grant select on public.v_edit_leases to authenticated;

-- ── 편집 임대 RPC (DESIGN-v2 8.4) ────────────────────────────
create function public.acquire_edit_lease(p_document_id bigint, p_client_label text default 'desktop') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_label text := left(coalesce(nullif(btrim(p_client_label), ''), 'desktop'), 80);
  v_l public.edit_leases;
  v_token uuid := gen_random_uuid();
  v_gen bigint;
  v_exp timestamptz := now() + interval '3 minutes';
  v_holder text;
begin
  perform app.lock_document(p_document_id);
  select * into v_l from public.edit_leases where document_id = p_document_id for update;

  if found and v_l.expires_at > now() then
    select display_name into v_holder from public.profiles where id = v_l.user_id;
    return jsonb_build_object(
      'acquired', false,
      'holder_id', v_l.user_id,
      'holder_name', v_holder,
      'client_label', v_l.client_label,
      'generation', v_l.generation,
      'expires_at', v_l.expires_at
    );
  end if;

  if not found then
    v_gen := 1;
    insert into public.edit_leases (document_id, token, generation, user_id, client_label, acquired_at, renewed_at, expires_at)
      values (p_document_id, v_token, v_gen, v_actor, v_label, now(), now(), v_exp);
  else
    v_gen := v_l.generation + 1;
    update public.edit_leases
      set token = v_token, generation = v_gen, user_id = v_actor, client_label = v_label,
          acquired_at = now(), renewed_at = now(), expires_at = v_exp
      where document_id = p_document_id;
  end if;

  return jsonb_build_object(
    'acquired', true,
    'token', v_token,
    'generation', v_gen,
    'expires_at', v_exp
  );
end $$;

create function public.renew_edit_lease(p_document_id bigint, p_token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  v_l public.edit_leases;
  v_exp timestamptz := now() + interval '3 minutes';
  v_holder text;
begin
  select * into v_l from public.edit_leases where document_id = p_document_id for update;
  if not found or v_l.token is distinct from p_token or v_l.user_id is distinct from v_actor then
    if found then
      select display_name into v_holder from public.profiles where id = v_l.user_id;
    end if;
    return jsonb_build_object(
      'status', 'lost',
      'holder_id', v_l.user_id,
      'holder_name', v_holder,
      'expires_at', v_l.expires_at
    );
  end if;

  update public.edit_leases set renewed_at = now(), expires_at = v_exp where document_id = p_document_id;
  return jsonb_build_object('status', 'ok', 'generation', v_l.generation, 'expires_at', v_exp);
end $$;

create function public.release_edit_lease(p_document_id bigint, p_token uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
begin
  delete from public.edit_leases
  where document_id = p_document_id and token = p_token and user_id = v_actor;
end $$;

create function public.take_over_edit_lease(
  p_document_id bigint, p_reason text, p_client_label text default 'desktop'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  v_label text := left(coalesce(nullif(btrim(p_client_label), ''), 'desktop'), 80);
  v_l public.edit_leases;
  v_token uuid := gen_random_uuid();
  v_gen bigint;
  v_exp timestamptz := now() + interval '3 minutes';
  v_prev_user uuid;
  v_prev_name text;
begin
  perform app.lock_document(p_document_id);
  select * into v_l from public.edit_leases where document_id = p_document_id for update;
  if not found then
    v_gen := 1;
    insert into public.edit_leases (document_id, token, generation, user_id, client_label, acquired_at, renewed_at, expires_at)
      values (p_document_id, v_token, v_gen, v_actor, v_label, now(), now(), v_exp);
  else
    v_prev_user := v_l.user_id;
    select display_name into v_prev_name from public.profiles where id = v_prev_user;
    v_gen := v_l.generation + 1;
    update public.edit_leases
      set token = v_token, generation = v_gen, user_id = v_actor, client_label = v_label,
          acquired_at = now(), renewed_at = now(), expires_at = v_exp
      where document_id = p_document_id;
  end if;

  perform app.log(v_actor, 'lease', p_document_id::text, 'lease_take_over',
    format('DOC-%s 편집 임대 인수%s', p_document_id, case when v_prev_name is not null then ' (이전: ' || v_prev_name || ')' else '' end),
    v_reason, null, p_document_id,
    jsonb_build_object('previous_user_id', v_prev_user, 'generation', v_gen,
      'audience', case when v_prev_user is not null then jsonb_build_array(v_prev_user) else '[]'::jsonb end));

  return jsonb_build_object('acquired', true, 'token', v_token, 'generation', v_gen, 'expires_at', v_exp);
end $$;

-- ── save_document_v2: 캔버스일 때 임대 토큰·세대 및 전역 150MB 예산 검사 ──
create or replace function public.save_document_v2(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint := (p->>'id')::bigint;
  v_kind text;
  v_actor uuid;
  v_token uuid;
  v_l public.edit_leases;
  v_holder text;
  v_canvas_bytes bigint;
begin
  select kind into v_kind from public.documents where id = v_id;
  if v_kind = 'canvas' then
    v_actor := app.require_human();
    perform app.lock_document(v_id);

    begin
      v_token := (p->>'lease_token')::uuid;
    exception when others then
      v_token := null;
    end;

    select * into v_l from public.edit_leases where document_id = v_id for update;
    if not found or v_token is null or v_l.token is distinct from v_token or v_l.user_id is distinct from v_actor then
      if found then
        select display_name into v_holder from public.profiles where id = v_l.user_id;
      end if;
      perform app.fail('PT409', '편집 임대가 만료되었거나 다른 창에서 편집 중입니다.',
        jsonb_build_object('reason', 'lease_lost', 'holder_id', v_l.user_id, 'holder_name', v_holder, 'expires_at', v_l.expires_at));
    end if;

    -- 만료됐더라도 토큰(세대)이 같으면 그 사이 아무도 가져가지 않았으므로 자동 연장
    update public.edit_leases
      set renewed_at = now(), expires_at = now() + interval '3 minutes'
      where document_id = v_id;

    -- 전역 캔버스 바이트 예산 150MB (압축 후 pg_column_size 합)
    select coalesce(sum(pg_column_size(r.content)), 0) into v_canvas_bytes
    from public.doc_revisions r
    join public.documents dd on dd.id = r.document_id
    where dd.kind = 'canvas';
    if v_canvas_bytes >= 150 * 1048576 then
      perform app.fail('PT507', '전역 캔버스 저장 예산(150MB)에 도달했습니다.');
    end if;
  end if;

  return app.save_document_core(p, true);
end $$;

-- ── search() 확장: 캔버스 search_text 사용 + 이슈 검색 추가 (DESIGN-v2 8.2, 13.5) ──
create or replace function public.search(p_q text)
returns table (kind text, id bigint, title text, subtitle text, snippet text, is_draft boolean, deleted boolean)
language sql stable security invoker set search_path = '' as $$
  with q as (select btrim(coalesce(p_q, '')) as q, app.like_pattern(btrim(coalesce(p_q, ''))) as pat)
  select * from (
    select 'build'::text, b.id, b.name, coalesce(b.title, ''), left(b.description, 120), false, false
    from public.builds b, q where q.q <> '' and (b.name ilike q.pat or b.title ilike q.pat or b.description ilike q.pat)
    union all
    select 'item', i.id, i.title, coalesce(b.name, '미배정'), left(i.scope_note, 120), false, false
    from public.build_items i left join public.builds b on b.id = i.build_id, q
    where q.q <> '' and (i.title ilike q.pat or i.scope_note ilike q.pat)
    union all
    select 'document', d.id, d.title,
      case when d.kind = 'canvas' then '캔버스 · ' else '' end ||
      case when d.latest_published_rev_id is null then '확정 전 초안' else 'v' || lp.version_no end,
      case when strpos(lower(coalesce(h.search_text, h.content)), lower(q.q)) > 0
        then substr(coalesce(h.search_text, h.content), greatest(strpos(lower(coalesce(h.search_text, h.content)), lower(q.q)) - 40, 1), 120)
        else left(coalesce(h.search_text, h.content), 120) end,
      d.latest_published_rev_id is null or d.latest_published_rev_id <> d.head_rev_id,
      d.deleted_at is not null
    from public.documents d
    join public.doc_revisions h on h.id = d.head_rev_id
    left join public.doc_revisions lp on lp.id = d.latest_published_rev_id, q
    where q.q <> '' and d.deleted_at is null and (d.title ilike q.pat or coalesce(h.search_text, h.content) ilike q.pat)
    union all
    select 'issue', iss.id, iss.title,
      coalesce('Build ' || b.name, '백로그') || ' · ' || iss.status,
      left(iss.description, 120),
      false,
      false
    from public.issues iss left join public.builds b on b.id = iss.build_id, q
    where q.q <> '' and iss.deleted_at is null
      and (
        iss.title ilike q.pat
        or iss.description ilike q.pat
        or ('ISSUE-' || iss.id::text) ilike q.pat
        or exists (select 1 from unnest(iss.labels) l where l ilike q.pat)
      )
  ) s (kind, id, title, subtitle, snippet, is_draft, deleted)
  limit 50
$$;

-- 권한 정리
revoke execute on all functions in schema app from public, anon;
revoke execute on function
  public.acquire_edit_lease(bigint, text),
  public.renew_edit_lease(bigint, uuid),
  public.release_edit_lease(bigint, uuid),
  public.take_over_edit_lease(bigint, text, text)
  from public, anon;

grant execute on function
  public.acquire_edit_lease(bigint, text),
  public.renew_edit_lease(bigint, uuid),
  public.release_edit_lease(bigint, uuid),
  public.take_over_edit_lease(bigint, text, text)
  to authenticated;

notify pgrst, 'reload schema';
