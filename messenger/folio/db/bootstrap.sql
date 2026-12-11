-- Folio 서버 DB 부트스트랩 (docs/design/folio-server-design.md 4.1)
-- Windows PostgreSQL 17 새 DB에 슈퍼유저로 한 번 실행한다. 그다음 저장소 마이그레이션(supabase/migrations)을
-- postgres 역할(슈퍼유저 아님)로 적용한다(apply.ts). Supabase 클라우드와 같은 조건을 만든다:
--   역할 anon / authenticated / service_role, 앱 객체 주인 postgres, 스키마 auth / storage / extensions,
--   auth.uid()는 PostgREST·FolioServer가 넣는 request.jwt.claims의 sub를 읽는다.
-- 열 이름은 클라우드(GoTrue, storage-api)와 같게 둔다. 그래야 덤프 데이터를 열 이름으로 옮길 수 있다.
-- 다시 실행해도 안전하다(이미 있으면 건너뛴다). 비밀번호는 여기서 정하지 않는다(설치가 따로 정한다).

-- ── 역할 ──────────────────────────────────────────────────────────────
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
  -- 앱 객체 주인(클라우드의 postgres와 같은 자리). 슈퍼유저가 아니다
  if not exists (select 1 from pg_roles where rolname = 'postgres') then create role postgres login createrole; end if;
  -- PostgREST 접속 역할: anon/authenticated로만 바꿀 수 있다. service_role은 주지 않는다(설계 4.2)
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login noinherit; end if;
  -- FolioServer 접속 역할: auth/storage 표 주인. 요청마다 authenticated로 바꿔 RLS를 받는다
  if not exists (select 1 from pg_roles where rolname = 'folio_server') then create role folio_server login noinherit; end if;
  -- 백업 역할(pg_dump): 모든 표를 읽기만 한다. RLS가 걸린 표도 덤프해야 하므로 bypassrls
  if not exists (select 1 from pg_roles where rolname = 'folio_backup') then create role folio_backup login bypassrls; end if;
end $$;
grant pg_read_all_data to folio_backup;

alter role postgres nosuperuser;
grant anon, authenticated, service_role to postgres;
grant anon, authenticated to authenticator;
grant anon, authenticated, service_role to folio_server;
-- 클라우드와 같은 요청 시간 제한(역할을 바꿀 때 적용된다)
alter role anon set statement_timeout = '3s';
alter role authenticated set statement_timeout = '8s';

do $$ begin
  execute format('grant connect, create, temporary on database %I to postgres, folio_server', current_database());
  execute format('grant connect on database %I to authenticator, folio_backup', current_database());
  execute format('revoke create, temporary on database %I from public', current_database());
  execute format('alter database %I set search_path to "$user", public, extensions', current_database());
end $$;

grant usage, create on schema public to postgres;
revoke create on schema public from public;
-- @folio:end-of-cluster-part
-- 위까지는 역할(클러스터 전체)과 DB 단위 설정이다. 복구(pg_restore)는 새 DB에 이 부분만 먼저 적용하고 나머지는 덤프에서 되살린다.

-- ── 확장 ──────────────────────────────────────────────────────────────
create schema if not exists extensions;
grant usage on schema extensions to postgres, anon, authenticated, service_role, folio_server;
create extension if not exists pg_trgm with schema extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;

-- ── auth ─────────────────────────────────────────────────────────────
create schema if not exists auth authorization folio_server;
grant usage on schema auth to postgres, anon, authenticated, service_role;

create table if not exists auth.users (
  instance_id uuid,
  id uuid primary key default gen_random_uuid(),
  aud varchar(255) default 'authenticated',
  role varchar(255) default 'authenticated',
  email varchar(255),
  encrypted_password varchar(255),
  email_confirmed_at timestamptz,
  invited_at timestamptz,
  confirmation_token varchar(255),
  confirmation_sent_at timestamptz,
  recovery_token varchar(255),
  recovery_sent_at timestamptz,
  email_change_token_new varchar(255),
  email_change varchar(255),
  email_change_sent_at timestamptz,
  last_sign_in_at timestamptz,
  raw_app_meta_data jsonb default '{}'::jsonb,
  raw_user_meta_data jsonb default '{}'::jsonb,
  is_super_admin boolean,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  phone text,
  phone_confirmed_at timestamptz,
  banned_until timestamptz,
  deleted_at timestamptz,
  is_anonymous boolean not null default false,
  confirmed_at timestamptz generated always as (least(email_confirmed_at, phone_confirmed_at)) stored
);
create unique index if not exists users_email_key on auth.users (lower(email)) where deleted_at is null;

create table if not exists auth.identities (
  provider_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  identity_data jsonb not null,
  provider text not null,
  last_sign_in_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  email text generated always as (lower(identity_data ->> 'email')) stored,
  id uuid primary key default gen_random_uuid(),
  unique (provider_id, provider)
);

-- 세션과 갱신 토큰은 FolioServer 전용 모양이다(클라우드에서 옮기지 않는다: 이전 뒤 모두 다시 로그인)
create table if not exists auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  refreshed_at timestamptz,
  not_after timestamptz,
  user_agent text,
  ip text,
  aal text not null default 'aal1'
);
create index if not exists sessions_user_idx on auth.sessions (user_id);

-- 갱신 토큰은 SHA-256 해시로만 둔다. 한 번 쓰면 revoked, 이미 쓴 토큰이 다시 오면 세션 전체를 끊는다
create table if not exists auth.refresh_tokens (
  id bigint generated always as identity primary key,
  token_hash text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  session_id uuid not null references auth.sessions (id) on delete cascade,
  parent bigint,
  revoked boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists refresh_tokens_session_idx on auth.refresh_tokens (session_id);

-- 일회용 토큰(CLI 로그인 링크 magiclink). 해시만 둔다
create table if not exists auth.one_time_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  token_type text not null check (token_type in ('magiclink')),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
grant execute on function auth.uid(), auth.role(), auth.jwt() to postgres, anon, authenticated, service_role;

-- 클라우드처럼 postgres는 auth 표를 읽고 쓰고 트리거를 걸 수 있다(마이그레이션의 auth.users 트리거)
grant all on all tables in schema auth to postgres;
grant all on all sequences in schema auth to postgres;
-- auth 표의 주인은 FolioServer(folio_server)다. 부트스트랩은 슈퍼유저가 돌리므로 주인을 넘긴다
alter table auth.users owner to folio_server;
alter table auth.identities owner to folio_server;
alter table auth.sessions owner to folio_server;
alter table auth.refresh_tokens owner to folio_server;
alter table auth.one_time_tokens owner to folio_server;

-- ── storage ──────────────────────────────────────────────────────────
create schema if not exists storage authorization folio_server;
grant usage on schema storage to postgres, anon, authenticated, service_role;

create table if not exists storage.buckets (
  id text primary key,
  name text not null unique,
  owner uuid,
  owner_id text,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  owner_id text,
  metadata jsonb,
  user_metadata jsonb,
  version text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  last_accessed_at timestamptz default now(),
  path_tokens text[] generated always as (string_to_array(name, '/')) stored,
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
-- 버킷은 RLS 없이 읽기만 연다(클라이언트는 쓰지 않는다. 마이그레이션이 postgres로 버킷을 만든다)

grant select, insert, update, delete on storage.objects to postgres, anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;
-- 마이그레이션이 storage.objects에 정책을 만든다(클라우드에서 postgres가 하던 일). 그래서 표 주인은 postgres다.
-- FolioServer(folio_server)는 주인이 아니므로 역할을 authenticated로 바꾸면 RLS를 그대로 받는다.
alter table storage.buckets owner to postgres;
alter table storage.objects owner to postgres;
grant select, insert, update, delete on storage.buckets, storage.objects to folio_server;

create or replace function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;
create or replace function storage.filename(name text) returns text language sql immutable as $$
  select (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)]
$$;
create or replace function storage.extension(name text) returns text language sql immutable as $$
  select reverse(split_part(reverse(storage.filename(name)), '.', 1))
$$;
grant execute on function storage.foldername(text), storage.filename(text), storage.extension(text)
  to postgres, anon, authenticated, service_role;

-- 클라우드처럼 storage 표를 SQL로 직접 지우지 못하게 한다. FolioServer만 storage.allow_delete_query를 켠다
create or replace function storage.protect_delete() returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('storage.allow_delete_query', true), 'false') <> 'true' then
    raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.' using errcode = '42501';
  end if;
  return null;
end $$;
drop trigger if exists protect_objects_delete on storage.objects;
create trigger protect_objects_delete before delete on storage.objects for each statement execute function storage.protect_delete();

-- ── 마이그레이션 기록(클라우드 supabase_migrations와 같은 모양) ─────────────
create schema if not exists supabase_migrations authorization postgres;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  statements text[],
  name text,
  created_by text,
  idempotency_key text unique,
  rollback text[]
);
alter table supabase_migrations.schema_migrations owner to postgres;

-- ── 기본 권한: 클라우드와 같게(postgres가 public에 만든 객체는 anon/authenticated/service_role에 열림) ──
-- 실제 앱 마이그레이션 20261209000001이 이 중 anon/authenticated 권한을 다시 걷는다(클라우드와 같은 순서)
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
