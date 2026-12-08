-- 읽기용 뷰와 읽기 RPC (DESIGN.md 4.3, 9.1). 모두 호출자 권한(INVOKER)으로 RLS를 그대로 받는다.

create view public.v_documents with (security_invoker = true) as
select
  d.id, d.parent_id, d.sort_order, d.discipline, d.title, d.head_rev_no, d.head_rev_id,
  d.latest_published_rev_id, d.deleted_at, d.created_at, d.created_by, d.updated_at, d.updated_by,
  lp.version_no as latest_version_no,
  lp.rev_no as latest_published_rev_no,
  lp.published_at as latest_published_at,
  case
    when d.latest_published_rev_id is null then 'draft'
    when d.latest_published_rev_id = d.head_rev_id then 'published'
    else 'published_with_changes'
  end as publish_state,
  cp.display_name as created_by_name,
  up.display_name as updated_by_name
from public.documents d
left join public.doc_revisions lp on lp.id = d.latest_published_rev_id
left join public.profiles cp on cp.id = d.created_by
left join public.profiles up on up.id = d.updated_by;

create view public.v_build_items with (security_invoker = true) as
select
  i.id, i.build_id, i.category_id, i.title, i.discipline, i.kind, i.status, i.scope_note,
  i.document_id, i.pinned_revision_id, i.carried_from_item_id, i.sort_order,
  i.created_at, i.created_by, i.updated_at, i.updated_by,
  b.name as build_name, b.status as build_status,
  c.name as category_name, c.sort_order as category_sort_order,
  d.title as document_title, d.deleted_at as document_deleted_at,
  pr.title as pinned_title, pr.version_no as pinned_version_no, pr.rev_no as pinned_rev_no,
  lp.id as latest_published_rev_id, lp.version_no as latest_version_no,
  (lp.id is not null and pr.id is not null and lp.id <> pr.id) as is_outdated,
  (select x.id from public.build_items x where x.carried_from_item_id = i.id) as carried_to_item_id,
  up.display_name as updated_by_name
from public.build_items i
left join public.builds b on b.id = i.build_id
left join public.categories c on c.id = i.category_id
left join public.documents d on d.id = i.document_id
left join public.doc_revisions pr on pr.id = i.pinned_revision_id
left join public.doc_revisions lp on lp.id = d.latest_published_rev_id
left join public.profiles up on up.id = i.updated_by;

-- 미배정 관리 (DESIGN 6.6)
create view public.v_unassigned_items with (security_invoker = true) as
select v.*,
  case
    when v.build_id is null then 'no_build'
    when v.document_id is null then 'no_document'
    else 'no_pin'
  end as unassigned_reason
from public.v_build_items v
where v.status in ('todo', 'in_progress')
  and (v.build_id is null or v.document_id is null or v.pinned_revision_id is null);

create view public.v_unlinked_documents with (security_invoker = true) as
select d.* from public.v_documents d
where d.deleted_at is null
  and not exists (select 1 from public.build_items i where i.document_id = d.id);

create view public.v_change_log with (security_invoker = true) as
select l.*, p.display_name as actor_name
from public.change_log l
left join public.profiles p on p.id = l.actor_id;

-- 리비전 목록(본문 제외) + 작성자 이름
create view public.v_revisions with (security_invoker = true) as
select r.id, r.document_id, r.rev_no, r.title, r.change_note, r.created_at, r.created_by,
       r.version_no, r.published_at, r.published_by, r.publish_note, octet_length(r.content) as bytes,
       cp.display_name as created_by_name, pp.display_name as published_by_name
from public.doc_revisions r
left join public.profiles cp on cp.id = r.created_by
left join public.profiles pp on pp.id = r.published_by;

-- 이 문서를 쓰는 빌드 목록은 v_build_items를 document_id로 거르면 된다.

create function public.get_home() returns jsonb
language sql stable security invoker set search_path = '' as $$
  with cur as (
    select b.* from public.builds b where b.status = 'active'
    order by b.ver_major desc, b.ver_minor desc, b.ver_patch desc, (b.ver_suffix is not null) desc, b.created_at desc, b.id desc
    limit 1
  ), nxt as (
    select b.* from public.builds b where b.status = 'planned'
    order by b.ver_major, b.ver_minor, b.ver_patch, (b.ver_suffix is not null), b.created_at, b.id
    limit 1
  )
  select jsonb_build_object(
    'current_build', (select jsonb_build_object(
        'id', c.id, 'name', c.name, 'title', c.title, 'target_date', c.target_date,
        'counts', (select jsonb_object_agg(s.status, s.n) from (
                     select i.status, count(*) n from public.build_items i where i.build_id = c.id group by i.status) s),
        'open_by_discipline', (select jsonb_object_agg(s.discipline, s.n) from (
                     select i.discipline, count(*) n from public.build_items i
                     where i.build_id = c.id and i.status in ('todo', 'in_progress') group by i.discipline) s),
        'outdated', (select count(*) from public.v_build_items v where v.build_id = c.id and v.is_outdated
                       and v.status in ('todo', 'in_progress')))
      from cur c),
    'next_build', (select jsonb_build_object('id', n.id, 'name', n.name, 'title', n.title, 'target_date', n.target_date,
        'items', (select count(*) from public.build_items i where i.build_id = n.id)) from nxt n),
    'recent_changes', (select coalesce(jsonb_agg(to_jsonb(r) - 'data' order by r.at desc), '[]'::jsonb) from (
        select * from public.v_change_log order by at desc limit 20) r),
    'unassigned_count', (select count(*) from public.v_unassigned_items)
  )
  where (select auth.uid()) is not null
$$;

create function app.like_pattern(p text) returns text
language sql immutable set search_path = '' as $$
  select '%' || replace(replace(replace(p, '\', '\\'), '%', '\%'), '_', '\_') || '%'
$$;

create function public.search(p_q text)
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
      case when d.latest_published_rev_id is null then '확정 전 초안' else 'v' || lp.version_no end,
      case when strpos(lower(h.content), lower(q.q)) > 0
        then substr(h.content, greatest(strpos(lower(h.content), lower(q.q)) - 40, 1), 120) else left(h.content, 120) end,
      d.latest_published_rev_id is null or d.latest_published_rev_id <> d.head_rev_id,
      d.deleted_at is not null
    from public.documents d
    join public.doc_revisions h on h.id = d.head_rev_id
    left join public.doc_revisions lp on lp.id = d.latest_published_rev_id, q
    where q.q <> '' and d.deleted_at is null and (d.title ilike q.pat or h.content ilike q.pat)
  ) s (kind, id, title, subtitle, snippet, is_draft, deleted)
  limit 50
$$;
