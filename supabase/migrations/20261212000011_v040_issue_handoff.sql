-- v0.4.0: 기획서 → 이슈 전달
-- 1) 확정본(DOC-…@vN)에서 직군별 이슈를 한 번에 만든다. 이슈와 기준 버전 연결을 한 트랜잭션으로 기록한다.
-- 2) 열람 확인 명단(확인/미확인 멤버, 직군 포함).
-- 기존 create_issue·link_issue_spec은 그대로 둔다(0.3.x 앱 호환).

-- p = {revision_id, build_id?, item_id?, issues: [{title, description?, discipline?, assignee_id?, due_date?, type?, priority?, labels?}]}
-- 모든 이슈는 같은 빌드·항목에 만든다(빌드 잠금 순서를 한 번으로). 기준 버전은 고른 확정 리비전 그대로 연결한다.
create function public.create_issues_from_revision(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  r public.doc_revisions;
  v_rev_id bigint;
  v_build bigint;
  v_item bigint;
  v_issue jsonb;
  v_id bigint;
  v_ids bigint[] := '{}';
  v_aud uuid[];
begin
  if p is null or jsonb_typeof(p) <> 'object' or jsonb_typeof(p->'issues') is distinct from 'array' then
    perform app.fail('PT422', '만들 이슈를 입력하세요.');
  end if;
  if jsonb_array_length(p->'issues') not between 1 and 10 then
    perform app.fail('PT422', '한 번에 이슈 1~10개를 만들 수 있습니다.');
  end if;
  begin
    v_rev_id := (p->>'revision_id')::bigint;
    v_build := nullif(p->>'build_id', '')::bigint;
    v_item := nullif(p->>'item_id', '')::bigint;
  exception when others then
    perform app.fail('PT422', '요청 값이 올바르지 않습니다.');
  end;
  select * into r from public.doc_revisions where id = v_rev_id;
  if not found or r.version_no is null then
    perform app.fail('PT422', '확정된 리비전에서만 이슈를 만들 수 있습니다.');
  end if;
  if not exists (select 1 from public.documents where id = r.document_id and deleted_at is null) then
    perform app.fail('PT422', '삭제된 기획서입니다.');
  end if;

  -- 잠금 순서: builds(create_issue 안) → issues → documents
  for v_issue in select value from jsonb_array_elements(p->'issues') loop
    if jsonb_typeof(v_issue) <> 'object' then perform app.fail('PT422', '이슈 형식이 올바르지 않습니다.'); end if;
    v_id := public.create_issue(jsonb_strip_nulls(jsonb_build_object(
      'title', v_issue->>'title', 'description', coalesce(v_issue->>'description', ''),
      'type', v_issue->>'type', 'priority', v_issue->>'priority', 'assignee_id', nullif(v_issue->>'assignee_id', ''),
      'discipline', nullif(v_issue->>'discipline', ''), 'due_date', nullif(v_issue->>'due_date', ''),
      'labels', coalesce(v_issue->'labels', '[]'::jsonb), 'build_id', v_build, 'item_id', v_item)));
    v_ids := v_ids || v_id;
  end loop;

  perform app.lock_document(r.document_id);
  foreach v_id in array v_ids loop
    insert into public.issue_spec_links (issue_id, document_id, revision_id, created_by)
      values (v_id, r.document_id, r.id, v_actor);
    v_aud := app.issue_audience(v_id);
    perform app.log(v_actor, 'issue', v_id::text, 'issue_link_spec',
      format('ISSUE-%s에 DOC-%s v%s 연결', v_id, r.document_id, r.version_no), null,
      (select build_id from public.issues where id = v_id), r.document_id,
      jsonb_build_object('before', null,
        'after', jsonb_build_object('document_id', r.document_id, 'revision_id', r.id, 'version_no', r.version_no),
        'from_revision', true, 'audience', to_jsonb(v_aud)));
  end loop;
  return to_jsonb(v_ids);
end $$;

-- 열람 확인 명단. 항목이면 항목 직군 멤버, 기획서면 활성 팀원 전체.
create function public.get_ack_roster(p_item_id bigint, p_revision_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  members uuid[];
begin
  if not app.is_member() then return null; end if;
  if p_item_id is not null then
    if not exists (select 1 from public.build_items where id = p_item_id and pinned_revision_id = p_revision_id) then return null; end if;
    members := app.item_audience(p_item_id);
  else
    if not exists (select 1 from public.doc_revisions r join public.documents d on d.id = r.document_id
        where r.id = p_revision_id and d.deleted_at is null and r.version_no is not null) then
      return null;
    end if;
    select coalesce(array_agg(p.id), '{}') into members from public.profiles p
    where p.status = 'active' and not p.is_ai and not p.must_change_password and p.deleted_at is null;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id', p.id, 'display_name', p.display_name,
      'discipline', p.discipline, 'acked_at', a.acked_at) order by p.discipline nulls last, (a.acked_at is null), p.display_name)
    from public.profiles p
    left join public.acks a on a.user_id = p.id and a.revision_id = p_revision_id
      and a.item_id is not distinct from p_item_id and a.for_item = (p_item_id is not null)
    where p.id = any(members)), '[]'::jsonb);
end $$;

revoke all on function public.create_issues_from_revision(jsonb), public.get_ack_roster(bigint, bigint) from public, anon;
grant execute on function public.create_issues_from_revision(jsonb), public.get_ack_roster(bigint, bigint) to authenticated;

notify pgrst, 'reload schema';
