-- v0.4.0: 리비전 검토 요청·승인, 통합 "내 할 일·검토함"
-- 규칙(AGENTS.md): 쓰기는 SECURITY DEFINER RPC, 읽기 뷰는 security_invoker + RLS, 기존 RPC 시그니처 유지.
-- 기존 표·열은 바꾸지 않는다(0.3.x 앱은 새 표를 모르고 그대로 동작한다).

-- ── 이력 동작 확장 ─────────────────────────────────────────────
alter table public.change_log drop constraint change_log_action_check,
  add constraint change_log_action_check check (action in (
  'create','update','delete','restore','move','save_revision','publish','status','complete','reopen',
  'assign_build','unassign_build','assign_doc','unassign_doc','repin','carry_over',
  'approve_user','set_role','set_status','reset_password',
  'comment','comment_resolve','comment_delete','ack','purge_orphans','reorder','set_delegate','feature_toggle',
  'issue_create','issue_update','issue_move','issue_build','issue_delete','issue_link_spec','issue_unlink_spec',
  'issue_repin_spec','issue_reassign','lease_take_over',
  'delete_user','set_doc_plan',
  -- v0.4.0
  'review_request','review_decide','review_cancel','issue_dependency'
));

-- ── 리비전 검토 ────────────────────────────────────────────────
-- 초안 리비전(rN)마다 검토자를 지정한다. 확정된 리비전도 기록은 남는다(불변 이력과 같이 읽기 전용).
create table public.revision_reviews (
  id bigint generated always as identity primary key,
  revision_id bigint not null,
  document_id bigint not null references public.documents(id),
  reviewer_id uuid not null references public.profiles(id),
  discipline text check (discipline is null or discipline in ('planning', 'dev', 'art3d', 'common')),
  state text not null default 'pending' check (state in ('pending', 'approved', 'changes_requested', 'canceled')),
  request_note text check (request_note is null or char_length(request_note) <= 1000),
  decision_note text check (decision_note is null or char_length(decision_note) <= 2000),
  due_date date,
  requested_by uuid not null references public.profiles(id),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  foreign key (revision_id, document_id) references public.doc_revisions(id, document_id),
  unique (revision_id, reviewer_id),
  check ((state in ('approved', 'changes_requested')) = (decided_at is not null))
);
create index revision_reviews_reviewer on public.revision_reviews (reviewer_id, state);
create index revision_reviews_document on public.revision_reviews (document_id, revision_id);
alter table public.revision_reviews enable row level security;
create policy members_read on public.revision_reviews for select to authenticated using ((select app.is_member()));
revoke all on public.revision_reviews from public, anon, authenticated;
grant select on public.revision_reviews to authenticated;

create or replace view public.v_revision_reviews with (security_invoker = true) as
select rr.id, rr.revision_id, rr.document_id, rr.reviewer_id, rr.discipline, rr.state, rr.request_note, rr.decision_note,
  rr.due_date, rr.requested_by, rr.requested_at, rr.decided_at,
  rp.display_name as reviewer_name, qp.display_name as requested_by_name,
  r.rev_no, r.version_no, d.title as document_title, d.head_rev_id = rr.revision_id as is_head
from public.revision_reviews rr
join public.doc_revisions r on r.id = rr.revision_id
join public.documents d on d.id = rr.document_id
left join public.profiles rp on rp.id = rr.reviewer_id
left join public.profiles qp on qp.id = rr.requested_by;
grant select on public.v_revision_reviews to authenticated;

-- p = {revision_id, reviewer_ids: [uuid], note?, due_date?}
-- 초안(확정 전) 리비전에만 요청한다. 같은 사람에게 다시 요청하면 상태를 '대기'로 되돌린다.
create function public.request_revision_review(p jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_role('editor');
  v_rev_id bigint;
  r public.doc_revisions;
  v_note text := app.optional_reason(p->>'note');
  v_due date;
  v_ids uuid[];
  v_bad int;
  v_count int := 0;
  v_uid uuid;
begin
  if p is null or jsonb_typeof(p) <> 'object' or jsonb_typeof(p->'reviewer_ids') is distinct from 'array' then
    perform app.fail('PT422', '검토자를 선택하세요.');
  end if;
  begin
    v_rev_id := (p->>'revision_id')::bigint;
    v_due := nullif(p->>'due_date', '')::date;
    v_ids := array(select distinct x::uuid from jsonb_array_elements_text(p->'reviewer_ids') x order by 1);
  exception when others then
    perform app.fail('PT422', '검토 요청 값이 올바르지 않습니다.');
  end;
  if cardinality(v_ids) = 0 or cardinality(v_ids) > 10 then
    perform app.fail('PT422', '검토자는 1~10명을 선택하세요.');
  end if;
  select * into r from public.doc_revisions where id = v_rev_id;
  if not found then perform app.fail('PT404', '리비전을 찾을 수 없습니다.'); end if;
  perform app.lock_document(r.document_id);
  if r.version_no is not null then
    perform app.fail('PT422', '이미 확정된 리비전은 검토를 요청할 수 없습니다.');
  end if;
  select count(*) into v_bad from unnest(v_ids) u
  where not exists (select 1 from public.profiles pr where pr.id = u and pr.status = 'active' and not pr.is_ai
    and pr.deleted_at is null and pr.role in ('admin', 'editor', 'viewer'));
  if v_bad > 0 then perform app.fail('PT422', '활성 팀원만 검토자로 지정할 수 있습니다.'); end if;

  foreach v_uid in array v_ids loop
    insert into public.revision_reviews (revision_id, document_id, reviewer_id, discipline, request_note, due_date, requested_by)
    select r.id, r.document_id, v_uid, pr.discipline, v_note, v_due, v_actor from public.profiles pr where pr.id = v_uid
    on conflict (revision_id, reviewer_id) do update
      set state = 'pending', request_note = excluded.request_note, due_date = excluded.due_date,
          requested_by = excluded.requested_by, requested_at = now(), decided_at = null, decision_note = null
      where public.revision_reviews.state <> 'pending' or public.revision_reviews.request_note is distinct from excluded.request_note
        or public.revision_reviews.due_date is distinct from excluded.due_date;
    if found then v_count := v_count + 1; end if;
  end loop;

  if v_count > 0 then
    perform app.log(v_actor, 'revision', r.id::text, 'review_request',
      format('%s r%s 검토 요청 (%s명)', r.title, r.rev_no, v_count), v_note, null, r.document_id,
      jsonb_build_object('rev_no', r.rev_no, 'reviewer_ids', to_jsonb(v_ids), 'due_date', v_due,
        'audience', to_jsonb(v_ids)));
  end if;
  return v_count;
end $$;

-- 검토자 본인이 승인(approved) 또는 수정 요청(changes_requested). 수정 요청은 의견이 필요하다.
create function public.decide_revision_review(p_review_id bigint, p_state text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  rr public.revision_reviews;
  r public.doc_revisions;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_aud uuid[];
  v_doc bigint;
begin
  if p_state is null or p_state not in ('approved', 'changes_requested') then
    perform app.fail('PT422', '승인 또는 수정 요청을 선택하세요.');
  end if;
  if p_state = 'changes_requested' and v_note is null then
    perform app.fail('PT422', '수정 요청에는 의견을 적어 주세요.');
  end if;
  if char_length(v_note) > 2000 then perform app.fail('PT422', '의견은 2000자 이하로 입력하세요.'); end if;
  select document_id into v_doc from public.revision_reviews where id = p_review_id;
  if not found then perform app.fail('PT404', '검토 요청을 찾을 수 없습니다.'); end if;
  perform app.lock_document(v_doc);
  select * into rr from public.revision_reviews where id = p_review_id for update;
  if rr.reviewer_id <> v_actor then perform app.fail('PT403', '지정된 검토자만 결정할 수 있습니다.'); end if;
  if rr.state = 'canceled' then perform app.fail('PT422', '취소된 검토 요청입니다.'); end if;
  select * into r from public.doc_revisions where id = rr.revision_id;
  if r.version_no is not null then perform app.fail('PT422', '이미 확정된 리비전입니다.'); end if;
  update public.revision_reviews set state = p_state, decision_note = v_note, decided_at = now() where id = p_review_id;
  select array_agg(distinct u) into v_aud from (
    select rr.requested_by as u union select r.created_by union
    select assignee_id from public.documents where id = rr.document_id and assignee_id is not null
  ) s where u is not null;
  perform app.log(v_actor, 'revision', r.id::text, 'review_decide',
    format('%s r%s %s', r.title, r.rev_no, case when p_state = 'approved' then '검토 승인' else '수정 요청' end),
    v_note, null, rr.document_id,
    jsonb_build_object('rev_no', r.rev_no, 'review_id', rr.id, 'state', p_state, 'audience', to_jsonb(coalesce(v_aud, '{}'))));
end $$;

-- 요청한 사람, 편집자 이상, 검토자 본인이 취소할 수 있다.
create function public.cancel_revision_review(p_review_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := app.require_human();
  rr public.revision_reviews;
  v_doc bigint;
begin
  select document_id into v_doc from public.revision_reviews where id = p_review_id;
  if not found then perform app.fail('PT404', '검토 요청을 찾을 수 없습니다.'); end if;
  perform app.lock_document(v_doc);
  select * into rr from public.revision_reviews where id = p_review_id for update;
  if rr.state = 'canceled' then return; end if;
  if v_actor not in (rr.requested_by, rr.reviewer_id) and app.my_role() not in ('editor', 'admin') then
    perform app.fail('PT403', '검토 요청을 취소할 수 없습니다.');
  end if;
  update public.revision_reviews set state = 'canceled', decided_at = null where id = p_review_id;
  perform app.log(v_actor, 'revision', rr.revision_id::text, 'review_cancel', '검토 요청 취소', null, null, rr.document_id,
    jsonb_build_object('review_id', rr.id, 'reviewer_id', rr.reviewer_id));
end $$;

-- 알림 종류: 나에게 온 검토 요청은 '담당 지정'과 같은 무게로 보여 준다.
create or replace function app.notification_kind(p_log public.change_log, p_uid uuid) returns text
language plpgsql stable set search_path = '' as $$
declare
  before_assignee text := p_log.data->'before'->>'assignee_id';
  after_assignee text := p_log.data->'after'->>'assignee_id';
begin
  if p_log.entity_type = 'comment' then
    if p_log.entity_id ~ '^[1-9][0-9]{0,18}$' and exists (
      select 1 from public.comments c
      where c.id = p_log.entity_id::numeric and c.deleted_at is null
        and position(lower('](' || p_uid::text || ')') in lower(c.body)) > 0
    ) then
      return 'mention';
    end if;
    return 'comment';
  end if;
  if p_log.action = 'review_request' then
    return 'assign';
  end if;
  if p_log.entity_type in ('document', 'issue') and after_assignee = p_uid::text
     and before_assignee is distinct from after_assignee then
    return 'assign';
  end if;
  if p_log.action = 'set_doc_plan'
     or (p_log.entity_type = 'issue' and p_log.data->'before' ? 'due_date'
         and p_log.data->'before'->'due_date' is distinct from p_log.data->'after'->'due_date') then
    return 'schedule';
  end if;
  if p_log.entity_type = 'issue' then
    return 'issue';
  end if;
  return 'publish';
end $$;

-- ── 통합 "내 할 일·검토함" ─────────────────────────────────────
-- 종류: doc(담당 기획서), issue(내 이슈), ack(열람 확인 요청), question(답할 질문), review(내 검토 요청)
-- 각 줄: kind, id, title, due(날짜 또는 null), path, sub(부가 설명), at(정렬용 시각)
create function public.get_my_work() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := app.actor();
begin
  if not app.is_member() then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(x order by (x->>'due') nulls last, x->>'at' desc) from (
    select jsonb_build_object('kind', 'doc', 'id', d.id, 'title', d.title, 'due', d.due_date,
      'path', '/docs/' || d.id, 'sub', 'DOC-' || d.id || case when d.latest_published_rev_id is null then ' · 확정 전'
        when d.latest_published_rev_id <> d.head_rev_id then ' · 초안 있음' else ' · 확정됨' end,
      'at', d.updated_at, 'discipline', d.discipline) as x
    from public.documents d
    where d.assignee_id = uid and d.deleted_at is null
    union all
    select jsonb_build_object('kind', 'issue', 'id', i.id, 'title', i.title, 'due', i.due_date,
      'path', '/issues/' || i.id, 'sub', 'ISSUE-' || i.id || ' · ' || i.status || ' · ' || i.priority
        || coalesce(' · Build ' || b.name, ' · 백로그'),
      'at', i.updated_at, 'discipline', i.discipline, 'status', i.status, 'priority', i.priority)
    from public.issues i left join public.builds b on b.id = i.build_id
    where i.assignee_id = uid and i.deleted_at is null and i.status in ('todo', 'in_progress', 'review')
    union all
    select jsonb_build_object('kind', 'review', 'id', rr.id, 'title', d.title || ' r' || r.rev_no, 'due', rr.due_date,
      'path', '/docs/' || d.id || '?tab=draft&rev=' || r.id, 'sub', '검토 요청 · ' || coalesce(qp.display_name, '팀원')
        || coalesce(' · ' || rr.request_note, ''),
      'at', rr.requested_at, 'discipline', d.discipline)
    from public.revision_reviews rr
    join public.doc_revisions r on r.id = rr.revision_id
    join public.documents d on d.id = rr.document_id
    left join public.profiles qp on qp.id = rr.requested_by
    where rr.reviewer_id = uid and rr.state = 'pending' and r.version_no is null and d.deleted_at is null
    union all
    select jsonb_build_object('kind', 'ack', 'id', i.id, 'title', i.title, 'due', b.target_date,
      'path', '/items/' || i.id, 'sub', 'ITEM-' || i.id || coalesce(' · Build ' || b.name, '') || ' · 열람 확인 요청',
      'at', i.updated_at, 'discipline', i.discipline)
    from public.build_items i left join public.builds b on b.id = i.build_id
    where i.pinned_revision_id is not null and i.status not in ('dropped', 'carried_over')
      and uid = any(app.item_audience(i.id))
      and not exists (select 1 from public.acks a where a.user_id = uid and a.item_id = i.id and a.revision_id = i.pinned_revision_id)
      and exists (select 1 from public.change_log l where l.entity_type = 'item' and l.entity_id = i.id::text
        and l.data->'audience' @> jsonb_build_array(uid) and
        ((l.action = 'repin' and l.data->'to_revision_id' = to_jsonb(i.pinned_revision_id))
          or (l.action = 'ack' and l.data->>'requested' = 'true' and l.data->'revision_id' = to_jsonb(i.pinned_revision_id))))
    union all
    select jsonb_build_object('kind', 'question', 'id', c.id, 'title', left(regexp_replace(c.body, '@\[([^]]*)\]\([0-9a-f-]{36}\)', '@\1', 'g'), 120),
      'due', null, 'path', case when c.target_type = 'revision' then
          '/docs/' || d.id || case when r.version_no is null then '?tab=draft&rev=' || r.id else '/v/' || r.version_no end
        else '/items/' || c.target_id end || '#comment-' || c.id,
      'sub', '질문 · ' || coalesce(ap.display_name, '팀원') || ' · ' || coalesce(d.title, it.title, ''),
      'at', c.created_at)
    from public.comments c
    left join public.doc_revisions r on c.target_type = 'revision' and r.id = c.target_id
    left join public.documents d on d.id = r.document_id
    left join public.build_items it on c.target_type = 'item' and it.id = c.target_id
    left join public.profiles ap on ap.id = c.created_by
    where c.kind = 'question' and c.parent_id is null and c.resolved_at is null and c.deleted_at is null
      and c.created_by <> uid and c.target_type in ('revision', 'item')
      and (d.id is null or d.deleted_at is null)
      and (
        (c.target_type = 'revision' and (d.assignee_id = uid or r.created_by = uid or d.created_by = uid))
        or (c.target_type = 'item' and it.created_by = uid)
        or position(lower('](' || uid::text || ')') in lower(c.body)) > 0
      )
    limit 300
  ) s), '[]'::jsonb);
end $$;

-- ── 권한 ─────────────────────────────────────────────────────
revoke all on function public.request_revision_review(jsonb), public.decide_revision_review(bigint, text, text),
  public.cancel_revision_review(bigint), public.get_my_work() from public, anon;
grant execute on function public.request_revision_review(jsonb), public.decide_revision_review(bigint, text, text),
  public.cancel_revision_review(bigint), public.get_my_work() to authenticated;
revoke all on function app.notification_kind(public.change_log, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
