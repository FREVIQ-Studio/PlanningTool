-- v0.5.0: HTML 첨부 허용(오너 요청). 기획서·이슈(이슈 댓글 이미지 포함) 첨부에 .html/.htm.
-- 크기 상한(10MB)·저장 공간 예산·AI 업로드 예산은 기존 규칙을 그대로 따른다.
-- 하위 호환: 0.4.0 앱은 이미지·PDF만 올리므로 영향이 없다. 보기 안전성은 앱(격리 iframe)과 CLI(내려받기만)가 맡는다.

update storage.buckets
  set allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/html']
  where id = 'attachments';

create or replace function app.valid_attachment_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  m text[] := regexp_match(p_name, '^docs/([1-9][0-9]{0,17})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif|pdf|html|htm)$');
begin
  if m is null then return false; end if;
  if exists (select 1 from public.attachments where storage_path = p_name) then
    return app.is_admin(auth.uid());
  end if;
  return exists (select 1 from public.documents where id = m[1]::bigint and deleted_at is null);
end $$;

create or replace function app.valid_issue_attachment_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  m text[] := regexp_match(p_name, '^issues/([1-9][0-9]{0,17})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif|html|htm)$');
begin
  if m is null or not app.is_member() then return false; end if;
  if app.my_role() = 'ai_drafter' and not app.ai_upload_allowed() then return false; end if;
  if exists (select 1 from public.attachments where storage_path = p_name) then return false; end if;
  return exists (select 1 from public.issues where id = m[1]::bigint and deleted_at is null);
end $$;

-- 이슈 첨부 등록(게이트 래퍼 뒤 원래 본문): 경로·형식 검사에 HTML 추가
CREATE OR REPLACE FUNCTION app.register_issue_attachment__core(p_issue_id bigint, p_storage_path text, p_original_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $f$
declare
  v_actor uuid := app.require_human();
  i public.issues;
  o record;
  v_id uuid;
  v_name text := left(btrim(coalesce(p_original_name, '')), 200);
  v_mime text;
begin
  select * into i from public.issues where id = p_issue_id for share;
  if not found or i.deleted_at is not null then perform app.fail('PT404', '이슈를 찾을 수 없습니다.'); end if;
  if p_storage_path is null
     or p_storage_path !~ '^issues/[1-9][0-9]{0,17}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif|html|htm)$'
     or split_part(p_storage_path, '/', 2) <> p_issue_id::text then
    perform app.fail('PT422', '첨부 경로가 올바르지 않습니다.');
  end if;
  v_id := substring(p_storage_path from '([0-9a-f-]{36})\.[a-z]+$')::uuid;
  if exists (select 1 from public.attachments where storage_path = p_storage_path) then
    if exists (select 1 from public.attachments where storage_path = p_storage_path and issue_id = p_issue_id) then return v_id; end if;
    perform app.fail('PT422', '첨부 경로가 올바르지 않습니다.');
  end if;
  select so.owner, so.owner_id, so.metadata into o
    from storage.objects so where so.bucket_id = 'attachments' and so.name = p_storage_path;
  if not found then perform app.fail('PT404', '업로드된 파일을 찾을 수 없습니다.'); end if;
  if coalesce(o.owner::text, o.owner_id) is distinct from v_actor::text then
    perform app.fail('PT403', '본인이 올린 파일만 등록할 수 있습니다.');
  end if;
  v_mime := coalesce(o.metadata ->> 'mimetype', 'application/octet-stream');
  if v_mime not in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'text/html') then
    perform app.fail('PT422', '이슈에는 이미지와 HTML만 첨부할 수 있습니다.');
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
  insert into public.attachments (id, document_id, issue_id, storage_path, original_name, mime, size_bytes, created_by)
    values (v_id, null, p_issue_id, p_storage_path, v_name, v_mime, coalesce((o.metadata ->> 'size')::bigint, 0), v_actor);
  perform app.log(v_actor, 'attachment', v_id::text, 'create', format('ISSUE-%s에 첨부 추가: %s', p_issue_id, v_name),
    null, i.build_id, null, jsonb_build_object('mime', v_mime, 'size', (o.metadata ->> 'size')::bigint, 'issue_id', p_issue_id));
  return v_id;
end $f$
;
