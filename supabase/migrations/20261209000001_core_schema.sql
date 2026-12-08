-- 기획툴 핵심 스키마 (DESIGN.md 4장)
-- 원칙: 클라이언트 역할(anon, authenticated)은 도메인 테이블에 쓰지 못한다. 쓰기는 SECURITY DEFINER RPC만.
--       권한 회수·부여는 마지막 마이그레이션(…_grants.sql)에서 한 번에 정리한다.

-- ── 기본 권한: 앞으로 만드는 객체에 자동으로 붙는 권한을 막는다 ───────────
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

create schema if not exists app;
revoke all on schema app from public;
alter default privileges in schema app revoke execute on functions from public, anon, authenticated;

create extension if not exists pg_trgm with schema extensions;

-- ── 사용자 프로필 ─────────────────────────────────────────────
create table public.profiles (
  id uuid primary key references auth.users (id) on delete restrict,
  display_name text not null check (char_length(display_name) between 1 and 40),
  role text not null default 'viewer' check (role in ('admin', 'editor', 'viewer')),
  discipline text check (discipline in ('planning', 'dev', 'art3d')),
  status text not null default 'pending' check (status in ('pending', 'active', 'disabled')),
  must_change_password boolean not null default false,
  approved_at timestamptz,
  approved_by uuid references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now()
);

-- ── 앱 메타(단일 행, 멤버가 읽음) / 앱 설정(단일 행, 관리자 RPC만) ──────────
create table public.app_meta (
  id boolean primary key default true check (id),
  workspace_name text not null default '기획툴' check (char_length(workspace_name) between 1 and 40),
  min_app_version text not null default '0.1.0' check (min_app_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  latest_app_version text check (latest_app_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  download_note text not null default '',
  last_backup_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.app_meta (id) values (true);

create table public.app_settings (
  id boolean primary key default true check (id),
  signup_code_hash text,
  require_email_confirmed boolean not null default false
);
insert into public.app_settings (id) values (true);

-- ── 빌드 ─────────────────────────────────────────────────────
create table public.builds (
  id bigint generated always as identity primary key,
  name text not null unique
    check (name ~ '^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})(-[a-z0-9]{1,20})?$'),
  ver_major int generated always as (split_part(split_part(name, '-', 1), '.', 1)::int) stored,
  ver_minor int generated always as (split_part(split_part(name, '-', 1), '.', 2)::int) stored,
  ver_patch int generated always as (split_part(split_part(name, '-', 1), '.', 3)::int) stored,
  ver_suffix text generated always as (nullif(substring(name from '-([a-z0-9]+)$'), '')) stored,
  title text check (title is null or char_length(title) <= 80),
  description text not null default '',
  target_date date,
  status text not null default 'planned' check (status in ('planned', 'active', 'done', 'archived')),
  first_done_at timestamptz,
  closed_at timestamptz,
  closed_by uuid references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles (id) on delete restrict,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete restrict
);

create table public.categories (
  id bigint generated always as identity primary key,
  build_id bigint not null references public.builds (id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (build_id, name),
  unique (id, build_id)
);

-- ── 기획서와 리비전 ────────────────────────────────────────────
create table public.documents (
  id bigint generated always as identity primary key,
  parent_id bigint references public.documents (id) on delete restrict,
  sort_order int not null default 0,
  discipline text not null default 'common' check (discipline in ('dev', 'art3d', 'common')),
  title text not null check (char_length(title) between 1 and 200),
  head_rev_no int not null default 0,
  head_rev_id bigint,
  latest_published_rev_id bigint,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles (id) on delete restrict,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete restrict,
  check (parent_id is null or parent_id <> id)
);

create table public.doc_revisions (
  id bigint generated always as identity primary key,
  document_id bigint not null references public.documents (id) on delete restrict,
  rev_no int not null check (rev_no >= 1),
  title text not null check (char_length(title) between 1 and 200),
  content text not null check (octet_length(content) <= 1048576),
  change_note text,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles (id) on delete restrict,
  version_no int check (version_no >= 1),
  published_at timestamptz,
  published_by uuid references public.profiles (id) on delete restrict,
  publish_note text,
  unique (document_id, rev_no),
  unique (id, document_id),
  unique (document_id, version_no),
  -- 확정 정보 네 칸은 모두 비어 있거나 모두 채워져 있어야 한다
  check (
    (version_no is null and published_at is null and published_by is null and publish_note is null)
    or (version_no is not null and published_at is not null and published_by is not null
        and publish_note is not null and char_length(btrim(publish_note)) > 0)
  )
);

alter table public.documents
  add constraint documents_head_rev_fk foreign key (head_rev_id, id)
    references public.doc_revisions (id, document_id) on delete restrict deferrable initially deferred,
  add constraint documents_latest_published_fk foreign key (latest_published_rev_id, id)
    references public.doc_revisions (id, document_id) on delete restrict deferrable initially deferred;

-- ── 첨부 ─────────────────────────────────────────────────────
create table public.attachments (
  id uuid primary key,
  document_id bigint not null references public.documents (id) on delete restrict,
  storage_path text not null unique,
  original_name text not null check (char_length(original_name) between 1 and 200),
  mime text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles (id) on delete restrict,
  unique (id, document_id)
);

-- 리비전 본문이 참조하는 첨부 (과거 리비전의 첨부 목록을 정확히 재현)
create table public.revision_attachments (
  revision_id bigint not null,
  attachment_id uuid not null,
  document_id bigint not null,
  primary key (revision_id, attachment_id),
  foreign key (revision_id, document_id) references public.doc_revisions (id, document_id) on delete restrict,
  foreign key (attachment_id, document_id) references public.attachments (id, document_id) on delete restrict
);

-- ── 반영 항목 ─────────────────────────────────────────────────
create table public.build_items (
  id bigint generated always as identity primary key,
  build_id bigint references public.builds (id) on delete restrict,
  category_id bigint,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  discipline text not null default 'common' check (discipline in ('dev', 'art3d', 'common')),
  kind text not null default 'feature' check (kind in ('feature', 'resource')),
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'done', 'carried_over', 'dropped')),
  scope_note text not null default '',
  document_id bigint references public.documents (id) on delete restrict,
  pinned_revision_id bigint,
  carried_from_item_id bigint unique references public.build_items (id) on delete restrict,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles (id) on delete restrict,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete restrict,
  foreign key (category_id, build_id) references public.categories (id, build_id) on delete restrict,
  foreign key (pinned_revision_id, document_id) references public.doc_revisions (id, document_id) on delete restrict,
  check (category_id is null or build_id is not null),
  check (pinned_revision_id is null or document_id is not null),
  check (carried_from_item_id is null or carried_from_item_id <> id),
  check (status <> 'done' or pinned_revision_id is not null)
);

-- ── 변경 이력 (불변) ───────────────────────────────────────────
create table public.change_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid references public.profiles (id) on delete restrict,
  entity_type text not null check (entity_type in ('build', 'category', 'item', 'document', 'revision', 'attachment', 'profile', 'settings')),
  entity_id text not null,
  build_id bigint,
  document_id bigint,
  action text not null,
  summary text not null,
  reason text,
  data jsonb
);

-- ── 인덱스 ───────────────────────────────────────────────────
create index build_items_build_idx on public.build_items (build_id, category_id, sort_order);
create index build_items_document_idx on public.build_items (document_id);
create index categories_build_idx on public.categories (build_id, sort_order);
create index documents_parent_idx on public.documents (parent_id, sort_order);
create index documents_title_trgm on public.documents using gin (title extensions.gin_trgm_ops);
create index doc_revisions_document_idx on public.doc_revisions (document_id, rev_no desc);
create index change_log_at_idx on public.change_log (at desc);
create index change_log_build_idx on public.change_log (build_id, at desc);
create index change_log_document_idx on public.change_log (document_id, at desc);
create index attachments_document_idx on public.attachments (document_id);
