-- v0.3.4: 확정 사유를 선택 사항으로.
-- 확정 정보(version_no, published_at, published_by)는 여전히 함께 채운다. 사유는 비워 둘 수 있고, 적으면 공백만으로는 안 된다.
-- 시그니처는 그대로다(p_publish_note에 null이나 빈 문자열을 보내면 사유 없이 확정).

do $$
declare c record;
begin
  for c in select conname from pg_constraint
    where conrelid = 'public.doc_revisions'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%publish_note%'
  loop
    execute format('alter table public.doc_revisions drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.doc_revisions add constraint doc_revisions_publish_fields check (
  ((version_no is null and published_at is null and published_by is null and publish_note is null)
    or (version_no is not null and published_at is not null and published_by is not null))
  and (publish_note is null or char_length(btrim(publish_note)) > 0)
);

-- 빈 사유는 null, 적으면 1000자 이하
create function app.optional_reason(p_reason text) returns text
language plpgsql immutable set search_path = '' as $$
begin
  if p_reason is null or char_length(btrim(p_reason)) = 0 then return null; end if;
  if char_length(p_reason) > 1000 then
    raise exception using errcode = 'PT422', message = '사유는 1000자 이하로 입력하세요.';
  end if;
  return btrim(p_reason);
end $$;
revoke all on function app.optional_reason(text) from public, anon, authenticated;

create or replace function public.publish_document(p_id bigint, p_rev_no int, p_publish_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_note text := app.optional_reason(p_publish_note);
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
  perform app.check_publish(r.id);
  -- 본문의 첨부 참조가 모두 이 문서에 등록돼 있는지 다시 확인
  if exists (
    select 1 from unnest(app.attachment_refs(d.kind, r.content)) a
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
