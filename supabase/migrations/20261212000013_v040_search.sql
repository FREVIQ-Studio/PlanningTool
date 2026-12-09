-- v0.4.0: 검색 강화 search_v2
-- 기존 search(text)는 그대로 둔다(0.3.x 앱 호환). search_v2는 필터·댓글/Q&A·첨부 파일명·제목 우선 정렬을 더한다.
-- 결과 수는 최대 60개, 읽기 권한은 RLS(security invoker)를 따른다.

create index if not exists issues_title_trgm on public.issues using gin (title extensions.gin_trgm_ops) where deleted_at is null;
create index if not exists build_items_title_trgm on public.build_items using gin (title extensions.gin_trgm_ops);
create index if not exists comments_body_trgm on public.comments using gin (body extensions.gin_trgm_ops) where deleted_at is null;
create index if not exists attachments_name_trgm on public.attachments using gin (original_name extensions.gin_trgm_ops);

create function app.like_prefix(p_q text) returns text
language sql immutable set search_path = '' as $$
  select replace(replace(replace(lower(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%'
$$;

-- 제목 일치 점수: 0 같음, 1 앞부분, 2 포함, 3 본문에서만 찾음
create function app.title_rank(p_title text, p_q text) returns int
language sql immutable set search_path = '' as $$
  select case when lower(p_title) = lower(p_q) then 0
    when lower(p_title) like app.like_prefix(p_q) then 1
    when strpos(lower(p_title), lower(p_q)) > 0 then 2 else 3 end
$$;

-- p_filter: {kinds?: ['build','item','document','issue','comment','attachment'], build_id?, discipline?, doc_kind?: 'markdown'|'canvas'}
create function public.search_v2(p_q text, p_filter jsonb default '{}'::jsonb)
returns table (kind text, id bigint, title text, subtitle text, snippet text, is_draft boolean, deleted boolean,
  path text, rank int, build_id bigint, discipline text)
language sql stable security invoker set search_path = '' as $$
  with q as (
    select btrim(coalesce(p_q, '')) as q, app.like_pattern(btrim(coalesce(p_q, ''))) as pat,
      coalesce(p_filter, '{}'::jsonb) as f
  ), f as (
    select q.*,
      case when jsonb_typeof(q.f->'kinds') = 'array' and jsonb_array_length(q.f->'kinds') > 0
        then array(select jsonb_array_elements_text(q.f->'kinds')) end as kinds,
      case when q.f->>'build_id' ~ '^[0-9]{1,18}$' then (q.f->>'build_id')::bigint end as fb,
      nullif(q.f->>'discipline', '') as fd,
      nullif(q.f->>'doc_kind', '') as fk
    from q where char_length(q.q) between 1 and 200
  ), hits as (
    select 'build'::text as kind, b.id, b.name as title, coalesce(b.title, '') as subtitle, left(b.description, 120) as snippet,
      false as is_draft, false as deleted, '/builds/' || b.id as path,
      least(app.title_rank(b.name, f.q), app.title_rank(coalesce(b.title, ''), f.q)) as rank, b.id as build_id, null::text as discipline,
      b.created_at as at
    from public.builds b, f
    where (f.kinds is null or 'build' = any(f.kinds)) and (f.fb is null or b.id = f.fb) and f.fd is null and f.fk is null
      and (b.name ilike f.pat or b.title ilike f.pat or b.description ilike f.pat)
    union all
    select 'item', i.id, i.title, coalesce('Build ' || b.name, '미배정'), left(i.scope_note, 120), false, false,
      '/items/' || i.id, app.title_rank(i.title, f.q), i.build_id, i.discipline, i.updated_at
    from public.build_items i left join public.builds b on b.id = i.build_id, f
    where (f.kinds is null or 'item' = any(f.kinds)) and (f.fb is null or i.build_id = f.fb)
      and (f.fd is null or i.discipline = f.fd) and f.fk is null
      and (i.title ilike f.pat or i.scope_note ilike f.pat)
    union all
    select 'document', d.id, d.title,
      case when d.kind = 'canvas' then '캔버스 · ' else '' end ||
      case when d.latest_published_rev_id is null then '확정 전 초안' else 'v' || lp.version_no end,
      case when strpos(lower(coalesce(h.search_text, h.content)), lower(f.q)) > 0
        then substr(coalesce(h.search_text, h.content), greatest(strpos(lower(coalesce(h.search_text, h.content)), lower(f.q)) - 40, 1), 120)
        else left(coalesce(h.search_text, h.content), 120) end,
      d.latest_published_rev_id is null or d.latest_published_rev_id <> d.head_rev_id, false,
      '/docs/' || d.id, app.title_rank(d.title, f.q), null, d.discipline, d.updated_at
    from public.documents d
    join public.doc_revisions h on h.id = d.head_rev_id
    left join public.doc_revisions lp on lp.id = d.latest_published_rev_id, f
    where (f.kinds is null or 'document' = any(f.kinds)) and d.deleted_at is null
      and (f.fd is null or d.discipline = f.fd) and (f.fk is null or d.kind = f.fk)
      and (f.fb is null or exists (select 1 from public.build_items bi where bi.document_id = d.id and bi.build_id = f.fb))
      and (d.title ilike f.pat or coalesce(h.search_text, h.content) ilike f.pat)
    union all
    select 'issue', iss.id, iss.title, 'ISSUE-' || iss.id || ' · ' || coalesce('Build ' || b.name, '백로그') || ' · ' || iss.status,
      left(iss.description, 120), false, false, '/issues/' || iss.id,
      case when ('ISSUE-' || iss.id::text) ilike f.q then 0 else app.title_rank(iss.title, f.q) end, iss.build_id, iss.discipline, iss.updated_at
    from public.issues iss left join public.builds b on b.id = iss.build_id, f
    where (f.kinds is null or 'issue' = any(f.kinds)) and iss.deleted_at is null and f.fk is null
      and (f.fb is null or iss.build_id = f.fb) and (f.fd is null or iss.discipline = f.fd)
      and (iss.title ilike f.pat or iss.description ilike f.pat or ('ISSUE-' || iss.id::text) ilike f.pat
        or exists (select 1 from unnest(iss.labels) l where l ilike f.pat))
    union all
    select 'comment', c.id,
      case c.target_type when 'revision' then d.title when 'item' then it.title else iss.title end,
      case when c.kind = 'question' then case when c.resolved_at is null then '질문(미해결)' else '질문(해결)' end else '댓글' end
        || ' · ' || coalesce(ap.display_name, '팀원'),
      substr(c.body, greatest(strpos(lower(c.body), lower(f.q)) - 40, 1), 120), false, false,
      case c.target_type
        when 'revision' then '/docs/' || d.id || case when r.version_no is null then '?tab=draft&rev=' || r.id else '/v/' || r.version_no end
        when 'item' then '/items/' || it.id
        else '/issues/' || iss.id end || case when c.target_type <> 'issue' then '#comment-' || c.id else '' end,
      3, coalesce(it.build_id, iss.build_id), coalesce(d.discipline, it.discipline, iss.discipline), c.created_at
    from public.comments c
    left join public.doc_revisions r on c.target_type = 'revision' and r.id = c.target_id
    left join public.documents d on d.id = r.document_id
    left join public.build_items it on c.target_type = 'item' and it.id = c.target_id
    left join public.issues iss on c.target_type = 'issue' and iss.id = c.target_id
    left join public.profiles ap on ap.id = c.created_by, f
    where (f.kinds is null or 'comment' = any(f.kinds)) and c.deleted_at is null and f.fk is null
      and c.body ilike f.pat
      and (d.id is not null and d.deleted_at is null or it.id is not null or iss.id is not null and iss.deleted_at is null)
      and (f.fb is null or coalesce(it.build_id, iss.build_id) = f.fb
        or exists (select 1 from public.build_items bi where bi.document_id = d.id and bi.build_id = f.fb))
      and (f.fd is null or coalesce(d.discipline, it.discipline, iss.discipline) = f.fd)
    union all
    select 'attachment', null::bigint, a.original_name,
      case when a.issue_id is not null then 'ISSUE-' || a.issue_id || ' 첨부' else 'DOC-' || a.document_id || ' 첨부' end,
      coalesce(d.title, iss.title, ''), false, false,
      case when a.issue_id is not null then '/issues/' || a.issue_id else '/docs/' || a.document_id || '?tab=info' end,
      app.title_rank(a.original_name, f.q), iss.build_id, coalesce(d.discipline, iss.discipline), a.created_at
    from public.attachments a
    left join public.documents d on d.id = a.document_id
    left join public.issues iss on iss.id = a.issue_id, f
    where (f.kinds is null or 'attachment' = any(f.kinds)) and f.fk is null
      and a.original_name ilike f.pat
      and (d.id is not null and d.deleted_at is null or iss.id is not null and iss.deleted_at is null)
      and (f.fb is null or iss.build_id = f.fb
        or exists (select 1 from public.build_items bi where bi.document_id = d.id and bi.build_id = f.fb))
      and (f.fd is null or coalesce(d.discipline, iss.discipline) = f.fd)
  )
  select h.kind, h.id, h.title, h.subtitle, h.snippet, h.is_draft, h.deleted, h.path, h.rank, h.build_id, h.discipline
  from hits h
  order by h.rank, case h.kind when 'document' then 0 when 'issue' then 1 when 'item' then 2 when 'build' then 3
    when 'comment' then 4 else 5 end, h.at desc nulls last
  limit 60
$$;

revoke all on function app.title_rank(text, text), app.like_prefix(text) from public, anon, authenticated;
grant execute on function app.title_rank(text, text), app.like_prefix(text) to authenticated;
revoke all on function public.search_v2(text, jsonb) from public, anon;
grant execute on function public.search_v2(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
