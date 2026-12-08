-- app 스키마 도우미와 불변·동결 트리거 (DESIGN.md 3.3, 3.4, 6장)
-- app 스키마는 PostgREST에 노출하지 않는다. 클라이언트가 실행할 수 있는 것은 my_role, is_member,
-- valid_attachment_path 셋뿐이다 (RLS·Storage 정책에서 필요). 나머지는 DEFINER RPC 안에서만 쓴다.

-- ── 역할 조회 ────────────────────────────────────────────────
create function app.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = auth.uid() and p.status = 'active'
$$;

create function app.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.status = 'active')
$$;

create function app.role_rank(p_role text) returns int
language sql immutable set search_path = '' as $$
  select case p_role when 'admin' then 3 when 'editor' then 2 when 'viewer' then 1 else 0 end
$$;

-- 활성 사용자만 통과. 반환값은 actor uuid.
create function app.actor() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception using errcode = 'PT401', message = '로그인이 필요합니다.';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_uid and p.status = 'active') then
    raise exception using errcode = 'PT403', message = '승인된 사용자만 사용할 수 있습니다.';
  end if;
  return v_uid;
end $$;

-- 최소 역할 확인. 반환값은 actor uuid.
create function app.require_role(p_min text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := app.actor();
  v_role text;
begin
  select p.role into v_role from public.profiles p where p.id = v_uid;
  if app.role_rank(v_role) < app.role_rank(p_min) then
    raise exception using errcode = 'PT403', message = '이 작업을 할 권한이 없습니다.';
  end if;
  return v_uid;
end $$;

create function app.is_admin(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = p_uid and p.status = 'active' and p.role = 'admin')
$$;

-- 사유 확인. 앞뒤 공백을 지운 값을 돌려준다.
create function app.require_reason(p_reason text) returns text
language plpgsql immutable set search_path = '' as $$
begin
  if p_reason is null or char_length(btrim(p_reason)) = 0 then
    raise exception using errcode = 'PT422', message = '사유를 입력해야 합니다.';
  end if;
  if char_length(p_reason) > 1000 then
    raise exception using errcode = 'PT422', message = '사유는 1000자 이하로 입력하세요.';
  end if;
  return btrim(p_reason);
end $$;

create function app.fail(p_code text, p_message text, p_detail jsonb default null) returns void
language plpgsql set search_path = '' as $$
begin
  if p_detail is null then
    raise exception using errcode = p_code, message = p_message;
  else
    raise exception using errcode = p_code, message = p_message, detail = p_detail::text;
  end if;
end $$;

-- 이력 기록 (모든 쓰기 RPC가 같은 트랜잭션에서 호출)
create function app.log(
  p_actor uuid, p_entity_type text, p_entity_id text, p_action text, p_summary text,
  p_reason text default null, p_build_id bigint default null, p_document_id bigint default null,
  p_data jsonb default null
) returns void
language sql security definer set search_path = '' as $$
  insert into public.change_log (actor_id, entity_type, entity_id, action, summary, reason, build_id, document_id, data)
  values (p_actor, p_entity_type, p_entity_id, p_action, p_summary, nullif(btrim(p_reason), ''), p_build_id, p_document_id, p_data)
$$;

-- 빌드 쓰기 잠금: 빌드 행을 잠그고 동결·관리자 전용 규칙을 검사한다 (DESIGN 6.4, 6.7)
create function app.lock_build_for_write(p_build_id bigint, p_actor uuid) returns public.builds
language plpgsql security definer set search_path = '' as $$
declare
  b public.builds;
begin
  select * into b from public.builds where id = p_build_id for update;
  if not found then
    perform app.fail('PT404', '빌드를 찾을 수 없습니다.');
  end if;
  if b.status in ('done', 'archived') then
    perform app.fail('PT422', format('빌드 %s은(는) %s 상태라 바꿀 수 없습니다.', b.name,
      case b.status when 'done' then '완료' else '보관' end));
  end if;
  if b.first_done_at is not null and not app.is_admin(p_actor) then
    perform app.fail('PT403', format('빌드 %s은(는) 한 번 완료된 빌드라 관리자만 수정할 수 있습니다.', b.name));
  end if;
  return b;
end $$;

-- 같은 형제 안에서 위/아래로 한 칸 옮기기 위한 순번 정리
create function app.check_direction(p_direction text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_direction is null or p_direction not in ('up', 'down') then
    raise exception using errcode = 'PT422', message = '이동 방향은 up 또는 down이어야 합니다.';
  end if;
end $$;

-- 본문의 att:<uuid> 참조 목록
create function app.attachment_refs(p_content text) returns uuid[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct m[1]::uuid), '{}')
  from regexp_matches(p_content, 'att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'g') as m
$$;

-- 리비전과 첨부 연결. 같은 문서의 등록된 첨부가 아니면 거부.
create function app.sync_revision_attachments(p_revision_id bigint, p_document_id bigint, p_content text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_refs uuid[] := app.attachment_refs(p_content);
  v_missing uuid;
begin
  select r into v_missing from unnest(v_refs) r
  where not exists (select 1 from public.attachments a where a.id = r and a.document_id = p_document_id)
  limit 1;
  if v_missing is not null then
    perform app.fail('PT422', format('본문이 이 문서에 등록되지 않은 첨부(%s)를 참조합니다.', v_missing));
  end if;
  insert into public.revision_attachments (revision_id, attachment_id, document_id)
  select p_revision_id, r, p_document_id from unnest(v_refs) r;
end $$;

-- Storage 업로드 경로 검사: docs/<문서 id>/<uuid>.<확장자>, 삭제되지 않은 문서
create function app.valid_attachment_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  m text[];
begin
  m := regexp_match(p_name, '^docs/([1-9][0-9]{0,17})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif|pdf)$');
  if m is null then
    return false;
  end if;
  return exists (select 1 from public.documents d where d.id = m[1]::bigint and d.deleted_at is null);
end $$;

-- ── 트리거: 불변 테이블 ───────────────────────────────────────
create function app.trg_doc_revisions_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = 'PT422', message = '기획서 리비전은 삭제할 수 없습니다.';
  end if;
  if new.id is distinct from old.id
     or new.document_id is distinct from old.document_id
     or new.rev_no is distinct from old.rev_no
     or new.title is distinct from old.title
     or new.content is distinct from old.content
     or new.change_note is distinct from old.change_note
     or new.created_at is distinct from old.created_at
     or new.created_by is distinct from old.created_by then
    raise exception using errcode = 'PT422', message = '기획서 리비전 내용은 바꿀 수 없습니다.';
  end if;
  if old.version_no is not null then
    raise exception using errcode = 'PT422', message = '확정된 리비전은 바꿀 수 없습니다.';
  end if;
  return new;
end $$;

create trigger doc_revisions_immutable
  before update or delete on public.doc_revisions
  for each row execute function app.trg_doc_revisions_immutable();

create function app.trg_change_log_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = 'PT422', message = '변경 이력은 수정하거나 지울 수 없습니다.';
end $$;

create trigger change_log_immutable
  before update or delete on public.change_log
  for each row execute function app.trg_change_log_immutable();

create function app.trg_no_truncate() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = 'PT422', message = format('%s 테이블은 비울 수 없습니다.', tg_table_name);
end $$;

create trigger doc_revisions_no_truncate before truncate on public.doc_revisions
  for each statement execute function app.trg_no_truncate();
create trigger change_log_no_truncate before truncate on public.change_log
  for each statement execute function app.trg_no_truncate();

-- ── 트리거: 완료·보관 빌드 동결 (항목·카테고리 INSERT/UPDATE/DELETE 전부) ──
create function app.trg_frozen_build_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_ids bigint[];
  v_name text;
begin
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

create trigger build_items_frozen_guard
  before insert or update or delete on public.build_items
  for each row execute function app.trg_frozen_build_guard();
create trigger categories_frozen_guard
  before insert or update or delete on public.categories
  for each row execute function app.trg_frozen_build_guard();

-- ── 트리거: 항목은 확정 리비전만 고정 ─────────────────────────────
create function app.trg_pin_must_be_published() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.pinned_revision_id is not null
     and not exists (select 1 from public.doc_revisions r
                     where r.id = new.pinned_revision_id and r.version_no is not null) then
    raise exception using errcode = 'PT422', message = '확정된 리비전만 빌드에 고정할 수 있습니다.';
  end if;
  return new;
end $$;

create trigger build_items_pin_published
  before insert or update of pinned_revision_id on public.build_items
  for each row execute function app.trg_pin_must_be_published();

-- ── 트리거: 기획서 계층 순환 금지 (동시 변경 경쟁은 advisory lock으로 직렬화) ──
create function app.trg_documents_no_cycle() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_cur bigint := new.parent_id;
  v_depth int := 0;
begin
  if new.parent_id is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext('documents_hierarchy'));
  while v_cur is not null loop
    if v_cur = new.id then
      raise exception using errcode = 'PT422', message = '기획서를 자기 하위 문서 아래로 옮길 수 없습니다.';
    end if;
    v_depth := v_depth + 1;
    if v_depth > 50 then
      raise exception using errcode = 'PT422', message = '기획서 계층이 너무 깊습니다.';
    end if;
    select d.parent_id into v_cur from public.documents d where d.id = v_cur;
  end loop;
  return new;
end $$;

create trigger documents_no_cycle
  before insert or update of parent_id on public.documents
  for each row execute function app.trg_documents_no_cycle();
