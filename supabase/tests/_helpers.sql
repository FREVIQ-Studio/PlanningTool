-- 테스트 도우미. 실행기(scripts/db-test.mjs)가 각 테스트 파일 앞에, 같은 트랜잭션 안에서 실행한다.
-- 트랜잭션은 끝에 ROLLBACK되므로 tests 스키마와 테스트 사용자·데이터는 DB에 남지 않는다.

create schema if not exists tests;

-- 테스트 사용자 생성: auth.users INSERT → 가입 트리거가 pending/viewer 프로필을 만든 뒤 상태·역할을 맞춘다
create or replace function tests.create_user(
  p_label text, p_role text default 'viewer', p_status text default 'active', p_meta jsonb default '{}'::jsonb
) returns uuid language plpgsql as $$
declare
  v uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, raw_user_meta_data, aud, role)
  values (v, p_label || '_' || substr(replace(v::text, '-', ''), 1, 10) || '@planning.test',
          jsonb_build_object('display_name', p_label) || p_meta, 'authenticated', 'authenticated');
  update public.profiles set role = p_role, status = p_status where id = v;
  return v;
end $$;

create or replace function tests.claims(p_uid uuid) returns void language plpgsql as $$
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  end if;
end $$;

-- p_uid 사용자로(NULL이면 anon) SQL 실행. 성공하면 'ok', 실패하면 SQLSTATE (예: PT403, 42501).
create or replace function tests.try_as(p_uid uuid, p_sql text) returns text language plpgsql as $$
declare
  v_state text;
  v_msg text;
begin
  begin
    perform tests.claims(p_uid);
    if p_uid is null then set local role anon; else set local role authenticated; end if;
    execute p_sql;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    return 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    perform set_config('tests.last_error', v_msg, true);
    return v_state;
  end;
end $$;

-- postgres(대시보드 SQL 편집기 상황)로 SQL 실행. 성공 'ok', 실패 SQLSTATE.
create or replace function tests.try(p_sql text) returns text language plpgsql as $$
declare
  v_state text;
  v_msg text;
begin
  begin
    execute p_sql;
    return 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    perform set_config('tests.last_error', v_msg, true);
    return v_state;
  end;
end $$;

-- p_uid 사용자로 SELECT 결과 하나(첫 행 첫 칸)를 text로 받는다. 오류는 그대로 올린다.
create or replace function tests.val_as(p_uid uuid, p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  perform tests.claims(p_uid);
  if p_uid is null then set local role anon; else set local role authenticated; end if;
  execute p_sql into v;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- p_uid 사용자로 실행한 SELECT의 행 수
create or replace function tests.count_as(p_uid uuid, p_sql text) returns bigint language plpgsql as $$
declare
  v bigint;
begin
  perform tests.claims(p_uid);
  if p_uid is null then set local role anon; else set local role authenticated; end if;
  execute 'select count(*) from (' || p_sql || ') t' into v;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

create or replace function tests.last_error() returns text language sql as $$
  select current_setting('tests.last_error', true)
$$;

grant usage on schema tests to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;

-- 원격 개발 DB에 가입 코드가 설정돼 있어도 테스트 사용자를 만들 수 있게, 이 트랜잭션 안에서만 해제한다.
update public.app_settings set signup_code_hash = null where id;

-- 테스트 안에서 만든 id를 이름으로 기억 (트랜잭션 끝에 사라짐)
create temp table if not exists _ids (k text primary key, v text) on commit drop;
create or replace function tests.put(p_k text, p_v text) returns text language sql as $$
  insert into _ids values (p_k, p_v) on conflict (k) do update set v = excluded.v returning v
$$;
create or replace function tests.id(p_k text) returns text language sql stable as $$
  select v from _ids where k = p_k
$$;
-- 사용자 uuid 단축
create or replace function tests.u(p_k text) returns uuid language sql stable as $$
  select v::uuid from _ids where k = p_k
$$;
