-- 기획서 RPC (DESIGN.md 6.1, 6.2, 7.3, 9.2, 10장)

create function app.check_doc_discipline(p_discipline text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_discipline is null or p_discipline not in ('dev', 'art3d', 'common') then
    raise exception using errcode = 'PT422', message = '직군은 dev, art3d, common 중 하나여야 합니다.';
  end if;
end $$;

create function app.clean_title(p_title text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
begin
  if v = '' then
    raise exception using errcode = 'PT422', message = '제목을 입력하세요.';
  end if;
  if char_length(v) > 200 then
    raise exception using errcode = 'PT422', message = '제목은 200자 이하로 입력하세요.';
  end if;
  return v;
end $$;

-- 문서 행 잠금 + 존재·삭제 확인
create function app.lock_document(p_id bigint) returns public.documents
language plpgsql security definer set search_path = '' as $$
declare
  d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  if not found then
    perform app.fail('PT404', '기획서를 찾을 수 없습니다.');
  end if;
  if d.deleted_at is not null then
    perform app.fail('PT422', '삭제된 기획서입니다.');
  end if;
  return d;
end $$;

create function public.create_document(
  p_parent_id bigint, p_discipline text, p_title text, p_content text default ''
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_title text := app.clean_title(p_title);
  v_doc bigint;
  v_rev bigint;
  v_sort int;
begin
  perform app.check_doc_discipline(p_discipline);
  if p_parent_id is not null and not exists (
       select 1 from public.documents where id = p_parent_id and deleted_at is null) then
    perform app.fail('PT404', '상위 기획서를 찾을 수 없습니다.');
  end if;
  if cardinality(app.attachment_refs(coalesce(p_content, ''))) > 0 then
    perform app.fail('PT422', '새 기획서는 첨부를 참조할 수 없습니다. 먼저 저장한 뒤 이미지를 올리세요.');
  end if;
  select coalesce(max(sort_order), 0) + 1 into v_sort from public.documents where parent_id is not distinct from p_parent_id;
  insert into public.documents (parent_id, sort_order, discipline, title, head_rev_no, created_by, updated_by)
    values (p_parent_id, v_sort, p_discipline, v_title, 1, v_actor, v_actor)
    returning id into v_doc;
  insert into public.doc_revisions (document_id, rev_no, title, content, created_by)
    values (v_doc, 1, v_title, coalesce(p_content, ''), v_actor)
    returning id into v_rev;
  update public.documents set head_rev_id = v_rev where id = v_doc;
  perform app.log(v_actor, 'document', v_doc::text, 'create', format('기획서 생성: %s', v_title), null, null, v_doc,
    jsonb_build_object('rev_no', 1, 'title', v_title, 'bytes', octet_length(coalesce(p_content, ''))));
  return v_doc;
end $$;

-- 저장: 낙관적 잠금 (base_rev_no가 최신이 아니면 PT409)
create function public.save_document(
  p_id bigint, p_base_rev_no int, p_title text, p_content text, p_change_note text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_title text := app.clean_title(p_title);
  d public.documents;
  v_head public.doc_revisions;
  v_rev bigint;
  v_name text;
begin
  if p_content is null then
    perform app.fail('PT422', '본문이 비어 있습니다.');
  end if;
  d := app.lock_document(p_id);
  select * into v_head from public.doc_revisions where id = d.head_rev_id;
  if p_base_rev_no is distinct from d.head_rev_no then
    select p.display_name into v_name from public.profiles p where p.id = v_head.created_by;
    perform app.fail('PT409', format('%s님이 먼저 저장했습니다 (리비전 %s).', v_name, d.head_rev_no),
      jsonb_build_object('head_rev_no', d.head_rev_no, 'saved_by', v_name, 'saved_at', v_head.created_at));
  end if;
  if v_head.title = v_title and v_head.content = p_content then
    return jsonb_build_object('rev_no', d.head_rev_no, 'rev_id', d.head_rev_id, 'unchanged', true);
  end if;
  insert into public.doc_revisions (document_id, rev_no, title, content, change_note, created_by)
    values (p_id, d.head_rev_no + 1, v_title, p_content, nullif(btrim(coalesce(p_change_note, '')), ''), v_actor)
    returning id into v_rev;
  perform app.sync_revision_attachments(v_rev, p_id, p_content);
  update public.documents
    set head_rev_no = d.head_rev_no + 1, head_rev_id = v_rev, title = v_title, updated_at = now(), updated_by = v_actor
    where id = p_id;
  perform app.log(v_actor, 'revision', v_rev::text, 'save_revision',
    format('%s 저장 (리비전 %s)', v_title, d.head_rev_no + 1), p_change_note, null, p_id,
    jsonb_build_object('rev_no', d.head_rev_no + 1, 'title', v_title, 'bytes', octet_length(p_content),
                       'title_changed', v_head.title <> v_title));
  return jsonb_build_object('rev_no', d.head_rev_no + 1, 'rev_id', v_rev, 'unchanged', false);
end $$;

-- 확정: 최신 리비전에만, 사유 필수, 번호 연속
create function public.publish_document(p_id bigint, p_rev_no int, p_publish_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_note text := app.require_reason(p_publish_note);
  d public.documents;
  r public.doc_revisions;
  v_version int;
begin
  d := app.lock_document(p_id);
  if p_rev_no is distinct from d.head_rev_no then
    perform app.fail('PT409', format('최신 리비전(%s)만 확정할 수 있습니다. 화면을 새로 고치세요.', d.head_rev_no),
      jsonb_build_object('head_rev_no', d.head_rev_no));
  end if;
  select * into r from public.doc_revisions where id = d.head_rev_id;
  if r.version_no is not null then
    perform app.fail('PT422', format('이 리비전은 이미 v%s로 확정됐습니다.', r.version_no));
  end if;
  -- 본문의 첨부 참조가 모두 이 문서에 등록돼 있는지 다시 확인
  if exists (
    select 1 from unnest(app.attachment_refs(r.content)) a
    where not exists (select 1 from public.revision_attachments ra where ra.revision_id = r.id and ra.attachment_id = a)
  ) then
    perform app.fail('PT422', '본문의 첨부 참조 중 등록되지 않은 것이 있습니다.');
  end if;
  select coalesce(max(version_no), 0) + 1 into v_version from public.doc_revisions where document_id = p_id;
  update public.doc_revisions
    set version_no = v_version, published_at = now(), published_by = v_actor, publish_note = v_note
    where id = r.id;
  update public.documents set latest_published_rev_id = r.id, updated_at = now(), updated_by = v_actor where id = p_id;
  perform app.log(v_actor, 'revision', r.id::text, 'publish', format('%s v%s 확정', r.title, v_version), v_note, null, p_id,
    jsonb_build_object('rev_no', r.rev_no, 'version_no', v_version, 'revision_id', r.id));
  return jsonb_build_object('version_no', v_version, 'revision_id', r.id);
end $$;

create function public.update_document_meta(p_id bigint, p_parent_id bigint, p_discipline text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  d public.documents;
begin
  perform app.check_doc_discipline(p_discipline);
  d := app.lock_document(p_id);
  if p_parent_id is not null and not exists (
       select 1 from public.documents where id = p_parent_id and deleted_at is null) then
    perform app.fail('PT404', '상위 기획서를 찾을 수 없습니다.');
  end if;
  if d.parent_id is not distinct from p_parent_id and d.discipline = p_discipline then
    return;
  end if;
  update public.documents
    set parent_id = p_parent_id, discipline = p_discipline, updated_at = now(), updated_by = v_actor,
        sort_order = case when d.parent_id is distinct from p_parent_id
          then (select coalesce(max(sort_order), 0) + 1 from public.documents where parent_id is not distinct from p_parent_id)
          else sort_order end
    where id = p_id;
  perform app.log(v_actor, 'document', p_id::text, 'update', format('%s 정보 변경', d.title), null, null, p_id,
    jsonb_build_object('before', jsonb_build_object('parent_id', d.parent_id, 'discipline', d.discipline),
                       'after', jsonb_build_object('parent_id', p_parent_id, 'discipline', p_discipline)));
end $$;

create function public.move_document(p_id bigint, p_direction text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  d public.documents;
  v_ids bigint[];
  v_pos int;
  v_other bigint;
begin
  perform app.check_direction(p_direction);
  d := app.lock_document(p_id);
  perform pg_advisory_xact_lock(hashtext('documents_hierarchy'));
  select array_agg(id order by sort_order, id) into v_ids
    from public.documents where parent_id is not distinct from d.parent_id and deleted_at is null;
  v_pos := array_position(v_ids, p_id);
  if (p_direction = 'up' and v_pos = 1) or (p_direction = 'down' and v_pos = cardinality(v_ids)) then
    return;
  end if;
  v_other := v_ids[v_pos + case when p_direction = 'up' then -1 else 1 end];
  v_ids[v_pos] := v_other;
  v_ids[v_pos + case when p_direction = 'up' then -1 else 1 end] := p_id;
  update public.documents s set sort_order = o.ord
    from unnest(v_ids) with ordinality as o(id, ord) where s.id = o.id;
  perform app.log(v_actor, 'document', p_id::text, 'move', format('%s 순서 변경', d.title), null, null, p_id,
    jsonb_build_object('direction', p_direction));
end $$;

create function public.delete_document(p_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_reason text := app.require_reason(p_reason);
  d public.documents;
begin
  d := app.lock_document(p_id);
  if not app.is_admin(v_actor) and d.created_by <> v_actor then
    perform app.fail('PT403', '본인이 만든 기획서만 삭제할 수 있습니다.');
  end if;
  if exists (select 1 from public.build_items where document_id = p_id) then
    perform app.fail('PT422', '반영 항목에 연결된 기획서는 삭제할 수 없습니다. 연결을 먼저 해제하세요.');
  end if;
  if exists (select 1 from public.documents where parent_id = p_id and deleted_at is null) then
    perform app.fail('PT422', '하위 기획서가 있어 삭제할 수 없습니다.');
  end if;
  update public.documents set deleted_at = now(), deleted_by = v_actor where id = p_id;
  perform app.log(v_actor, 'document', p_id::text, 'delete', format('기획서 삭제: %s', d.title), v_reason, null, p_id);
end $$;

create function public.restore_document(p_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('admin');
  v_reason text := app.require_reason(p_reason);
  d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  if not found then
    perform app.fail('PT404', '기획서를 찾을 수 없습니다.');
  end if;
  if d.deleted_at is null then
    return;
  end if;
  if d.parent_id is not null and exists (select 1 from public.documents where id = d.parent_id and deleted_at is not null) then
    perform app.fail('PT422', '상위 기획서가 삭제된 상태입니다. 상위 기획서를 먼저 복원하세요.');
  end if;
  update public.documents set deleted_at = null, deleted_by = null where id = p_id;
  perform app.log(v_actor, 'document', p_id::text, 'restore', format('기획서 복원: %s', d.title), v_reason, null, p_id);
end $$;

-- 첨부 등록: 메타데이터는 storage.objects에서 서버가 직접 읽는다
create function public.register_attachment(p_document_id bigint, p_storage_path text, p_original_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  d public.documents;
  o record;
  v_id uuid;
  v_name text := left(btrim(coalesce(p_original_name, '')), 200);
begin
  d := app.lock_document(p_document_id);
  if not app.valid_attachment_path(p_storage_path)
     or split_part(p_storage_path, '/', 2) <> p_document_id::text then
    perform app.fail('PT422', '첨부 경로가 올바르지 않습니다.');
  end if;
  select so.owner, so.owner_id, so.metadata into o
    from storage.objects so where so.bucket_id = 'attachments' and so.name = p_storage_path;
  if not found then
    perform app.fail('PT404', '업로드된 파일을 찾을 수 없습니다.');
  end if;
  if coalesce(o.owner::text, o.owner_id) is distinct from v_actor::text then
    perform app.fail('PT403', '본인이 올린 파일만 등록할 수 있습니다.');
  end if;
  v_id := substring(p_storage_path from '([0-9a-f-]{36})\.[a-z]+$')::uuid;
  if exists (select 1 from public.attachments where storage_path = p_storage_path) then
    return v_id;
  end if;
  if v_name = '' then
    v_name := v_id::text;
  end if;
  insert into public.attachments (id, document_id, storage_path, original_name, mime, size_bytes, created_by)
    values (v_id, p_document_id, p_storage_path, v_name,
            coalesce(o.metadata ->> 'mimetype', 'application/octet-stream'),
            coalesce((o.metadata ->> 'size')::bigint, 0), v_actor);
  perform app.log(v_actor, 'attachment', v_id::text, 'create', format('%s에 첨부 추가: %s', d.title, v_name), null, null, p_document_id,
    jsonb_build_object('mime', o.metadata ->> 'mimetype', 'size', (o.metadata ->> 'size')::bigint));
  return v_id;
end $$;
