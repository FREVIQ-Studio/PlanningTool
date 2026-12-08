create table public.doc_links (
  id bigint generated always as identity primary key,
  revision_id bigint not null references public.doc_revisions(id),
  target_type text not null check (target_type in ('document','item','build','issue')),
  target_id bigint,
  target_version int check (target_version > 0),
  source_document_id bigint,
  target_name text,
  check (target_id is not null or (target_type = 'build' and target_name is not null))
);
create unique index doc_links_unversioned on public.doc_links (revision_id, target_type, coalesce(target_id, 0), coalesce(target_name, ''))
  where target_version is null;
create unique index doc_links_versioned on public.doc_links (revision_id, target_type, target_id, target_version, coalesce(source_document_id, 0))
  where target_version is not null;
create index doc_links_target on public.doc_links (target_type, target_id);
create index doc_links_source on public.doc_links (source_document_id) where source_document_id is not null;
alter table public.doc_links enable row level security;
revoke all on public.doc_links from public, anon, authenticated;

create or replace function app.after_revision_saved(p_revision_id bigint) returns void
language sql set search_path = '' as $$
  insert into public.doc_links (revision_id, target_type, target_id, target_version, source_document_id, target_name)
  select p_revision_id, case m[1] when 'DOC' then 'document' when 'ITEM' then 'item' when 'ISSUE' then 'issue' else 'build' end,
    coalesce(m[2]::bigint, b.id), m[4]::int, m[3]::bigint, case when b.id is null then m[5] end
  from public.doc_revisions r join public.documents d on d.id = r.document_id
  cross join lateral regexp_matches(r.content,
    '(?<![a-zA-Z0-9_@-])(?:(DOC|ITEM|ISSUE)-([1-9][0-9]{0,17})(?:@DOC-([1-9][0-9]{0,17})(?=@v))?(?:@v([1-9][0-9]{0,8}))?|BUILD-((?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})(?:-[a-z0-9]{1,20})?))(?![a-zA-Z0-9_@-])', 'g') m
  left join public.builds b on b.name = m[5]
  where r.id = p_revision_id and d.kind = 'markdown'
    and (m[3] is null or m[1] = 'ITEM') and (m[4] is null or m[1] <> 'ISSUE')
  on conflict do nothing
$$;

create function app.backfill_doc_links() returns void
language plpgsql set search_path = '' as $$
declare saved bigint;
begin
  for saved in select r.id from public.doc_revisions r join public.documents d on d.id = r.document_id
    where d.kind = 'markdown' and r.content ~ '(DOC|ITEM|ISSUE|BUILD)-' loop
    perform app.after_revision_saved(saved);
  end loop;
end $$;

revoke all on function app.backfill_doc_links() from public, anon, authenticated;
select app.backfill_doc_links();

create function public.get_doc_backlinks(p_document_id bigint) returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.actor();
  if not exists (select 1 from public.documents where id = p_document_id and deleted_at is null) then return; end if;
  return query
    select jsonb_build_object('id', d.id, 'title', r.title, 'rev_no', r.rev_no, 'version_no', r.version_no,
      'target_versions', array_agg(distinct l.target_version order by l.target_version))
    from public.doc_links l join public.doc_revisions r on r.id = l.revision_id
    join public.documents d on d.id = r.document_id
    where ((l.target_type = 'document' and l.target_id = p_document_id) or l.source_document_id = p_document_id)
      and d.deleted_at is null and d.id <> p_document_id and r.id in (d.head_rev_id, d.latest_published_rev_id)
    group by d.id, r.id, r.title, r.rev_no, r.version_no order by d.id, r.rev_no desc limit 100;
end $$;

create table public.acks (
  id bigint generated always as identity primary key,
  item_id bigint references public.build_items(id) on delete set null,
  -- Kept after an item is deleted so an item receipt never becomes a document receipt.
  for_item boolean not null,
  revision_id bigint not null references public.doc_revisions(id),
  user_id uuid not null references public.profiles(id),
  acked_at timestamptz not null default now(),
  check (for_item or item_id is null)
);
create unique index acks_by_item on public.acks (item_id, revision_id, user_id) where item_id is not null;
create unique index acks_by_document on public.acks (revision_id, user_id) where not for_item;
alter table public.acks enable row level security;
revoke all on public.acks from public, anon, authenticated;

create function public.ack_item(p_item_id bigint, p_revision_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_human();
  i public.build_items;
begin
  select * into i from public.build_items where id = p_item_id for share;
  if not found then perform app.fail('PT404', '항목을 찾을 수 없습니다.'); end if;
  if p_revision_id is null or i.pinned_revision_id is distinct from p_revision_id then
    perform app.fail('PT409', '고정 버전이 바뀌었습니다. 새 버전을 열어 확인하세요.');
  end if;
  insert into public.acks (item_id, for_item, revision_id, user_id)
  values (p_item_id, true, p_revision_id, uid) on conflict do nothing;
  if found then
    perform app.log(uid, 'item', i.id::text, 'ack', '열람 확인: ' || i.title, null, i.build_id, i.document_id,
      jsonb_build_object('revision_id', p_revision_id));
  end if;
end $$;

create function public.ack_document(p_revision_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_human();
  doc_id bigint;
begin
  select d.id into doc_id from public.doc_revisions r join public.documents d on d.id = r.document_id
  where r.id = p_revision_id and r.version_no is not null and d.deleted_at is null for share of d;
  if not found then perform app.fail('PT404', '확정본을 찾을 수 없습니다.'); end if;
  insert into public.acks (item_id, for_item, revision_id, user_id)
  values (null, false, p_revision_id, uid) on conflict do nothing;
  if found then
    perform app.log(uid, 'revision', p_revision_id::text, 'ack', '확정 기획서 열람 확인', null, null, doc_id);
  end if;
end $$;

create function public.get_ack_state(p_item_id bigint, p_revision_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := app.actor();
  members uuid[];
begin
  if p_item_id is not null then
    if not exists (select 1 from public.build_items where id = p_item_id and pinned_revision_id = p_revision_id) then return null; end if;
    members := app.item_audience(p_item_id);
  elsif not exists (select 1 from public.doc_revisions r join public.documents d on d.id = r.document_id
      where r.id = p_revision_id and d.deleted_at is null and r.version_no is not null) then
    return null;
  end if;
  return jsonb_build_object('confirmed', count(*) filter (where user_id = any(members)), 'total', cardinality(members),
    'mine', coalesce(bool_or(user_id = uid), false))
  from public.acks where revision_id = p_revision_id and item_id is not distinct from p_item_id and for_item = (p_item_id is not null);
end $$;

create function public.request_item_ack(p_item_id bigint, p_revision_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := app.require_role('editor');
  i public.build_items;
begin
  select * into i from public.build_items where id = p_item_id for update;
  if not found then perform app.fail('PT404', '항목을 찾을 수 없습니다.'); end if;
  if p_revision_id is null or i.pinned_revision_id is distinct from p_revision_id then
    perform app.fail('PT409', '고정 버전이 바뀌었습니다.');
  end if;
  if exists (select 1 from public.change_log where entity_type = 'item' and entity_id = p_item_id::text
    and action = 'ack' and data->>'requested' = 'true' and data->'revision_id' = to_jsonb(p_revision_id)
    and at >= now() - interval '24 hours') then return; end if;
  perform app.log(uid, 'item', p_item_id::text, 'ack', '열람 확인 요청: ' || i.title, null, i.build_id, i.document_id,
    jsonb_build_object('requested', true, 'revision_id', p_revision_id));
end $$;

revoke all on function public.get_doc_backlinks(bigint), public.ack_item(bigint,bigint), public.ack_document(bigint),
  public.get_ack_state(bigint,bigint), public.request_item_ack(bigint,bigint) from public, anon;
grant execute on function public.get_doc_backlinks(bigint), public.ack_item(bigint,bigint), public.ack_document(bigint),
  public.get_ack_state(bigint,bigint), public.request_item_ack(bigint,bigint) to authenticated;
