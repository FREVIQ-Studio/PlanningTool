-- v0.5.0 CLI S1 (docs/DESIGN-ai-cli.md 4.7, 5.6, 6.3)
-- 요청 영수증(멱등), AI 트랜잭션 단위 쓰기 집계, change_log의 via·AI 표시.
-- 헤더가 없는 요청(0.4.0 앱)의 동작은 바뀌지 않는다.

-- ── 요청 헤더 읽기 (PostgREST가 request.headers에 소문자 이름으로 넣는다) ──
create function app.request_header(p_name text) returns text
language plpgsql stable set search_path = '' as $$
declare v text := current_setting('request.headers', true);
begin
  if v is null or v = '' then return null; end if;
  return (v::jsonb)->>p_name;
exception when others then
  return null;
end $$;

-- x-pt-client: 표시·감사용 자기 신고 값. 출력 가능한 ASCII 160자까지만 받는다.
create function app.request_client() returns text
language sql stable set search_path = '' as $$
  select case when h ~ '^[\x20-\x7e]{1,160}$' then h end
  from (select app.request_header('x-pt-client') as h) s
$$;

-- ── 요청 영수증 ──
create table app.request_receipts (
  actor_id uuid not null,
  request_id uuid not null,
  op text not null,
  input_hash text not null default '',
  txid bigint not null,
  entity_type text,
  entity_id text,
  at timestamptz not null default now(),
  primary key (actor_id, request_id)
);
create index request_receipts_tx_idx on app.request_receipts (actor_id, txid);
create index request_receipts_at_idx on app.request_receipts (at);

-- 게이트가 최상위 쓰기 RPC에서 부른다. 같은 트랜잭션의 중첩 호출은 통과한다.
create function app.check_request_receipt(p_actor uuid, p_op text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_raw text := app.request_header('x-pt-request-id');
  v_req uuid;
  v_hash text := coalesce(app.request_header('x-pt-input-hash'), '');
  v_tx bigint := txid_current();
  v_new boolean;
  r app.request_receipts;
begin
  if p_actor is null or v_raw is null then return; end if;
  if v_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    perform app.fail('PT422', '요청 ID 형식이 올바르지 않습니다.');
  end if;
  if v_hash !~ '^[0-9a-f]{0,64}$' then perform app.fail('PT422', '입력 해시 형식이 올바르지 않습니다.'); end if;
  v_req := v_raw::uuid;
  insert into app.request_receipts (actor_id, request_id, op, input_hash, txid)
    values (p_actor, v_req, p_op, v_hash, v_tx)
    on conflict (actor_id, request_id) do nothing
    returning true into v_new;
  if v_new then return; end if;
  select * into r from app.request_receipts where actor_id = p_actor and request_id = v_req;
  if r.op = p_op and r.input_hash = v_hash then
    perform app.fail('PT409', '이미 처리한 요청입니다.', jsonb_build_object('reason', 'duplicate_request',
      'op', r.op, 'entity_type', r.entity_type, 'entity_id', r.entity_id, 'at', r.at));
  end if;
  perform app.fail('PT409', '같은 요청 ID로 다른 작업을 보냈습니다.', jsonb_build_object('reason', 'request_id_reused', 'op', r.op));
end $$;

-- ── AI 쓰기 집계 (트랜잭션당 1회) ──
create table app.ai_write_ticks (
  uid uuid not null,
  txid bigint not null,
  op text not null,
  at timestamptz not null default now(),
  primary key (uid, txid)
);
create index ai_write_ticks_at_idx on app.ai_write_ticks (uid, at);

create function app.tick_ai_write(p_uid uuid, p_op text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_hour int; v_day int; v_new int;
begin
  perform pg_advisory_xact_lock(hashtext('ai_write:' || p_uid::text));
  insert into app.ai_write_ticks (uid, txid, op) values (p_uid, txid_current(), p_op)
    on conflict do nothing;
  get diagnostics v_new = row_count;
  if v_new = 0 then return; end if;
  select count(*) filter (where at >= now() - interval '1 hour'), count(*) into v_hour, v_day
    from app.ai_write_ticks where uid = p_uid and at >= now() - interval '24 hours';
  if v_hour > 120 or v_day > 600 then
    perform app.fail('PT429', 'AI 쓰기 한도(시간당 120회, 하루 600회)를 초과했습니다.',
      jsonb_build_object('reason', 'ai_write_quota', 'hour', v_hour, 'day', v_day));
  end if;
  if random() < 0.02 then
    delete from app.ai_write_ticks where at < now() - interval '2 days';
    delete from app.request_receipts where at < now() - interval '7 days';
  end if;
end $$;

revoke execute on function app.request_header(text), app.request_client(),
  app.check_request_receipt(uuid, text), app.tick_ai_write(uuid, text) from public, anon, authenticated;

-- ── change_log 행동 추가 ──
alter table public.change_log drop constraint change_log_action_check;
alter table public.change_log add constraint change_log_action_check check (action in (
  'create', 'update', 'delete', 'restore', 'move', 'save_revision', 'publish', 'status', 'complete', 'reopen',
  'assign_build', 'unassign_build', 'assign_doc', 'unassign_doc', 'repin', 'carry_over', 'approve_user', 'set_role',
  'set_status', 'reset_password', 'comment', 'comment_resolve', 'comment_delete', 'ack', 'purge_orphans', 'reorder',
  'set_delegate', 'feature_toggle', 'issue_create', 'issue_update', 'issue_move', 'issue_build', 'issue_delete',
  'issue_link_spec', 'issue_unlink_spec', 'issue_repin_spec', 'issue_reassign', 'lease_take_over', 'delete_user',
  'set_doc_plan', 'review_request', 'review_decide', 'review_cancel', 'issue_dependency',
  'cli_login', 'set_ai_grants'));

-- ── app.log: via, AI 행위자 표시, 영수증 대상 갱신 ──
create or replace function app.log(
  p_actor uuid, p_entity_type text, p_entity_id text, p_action text, p_summary text,
  p_reason text default null, p_build_id bigint default null, p_document_id bigint default null,
  p_data jsonb default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_extra jsonb := '{}'::jsonb;
  v_client text := app.request_client();
  v_ai record;
begin
  if p_action <> 'reset_password' and p_entity_type <> 'profile' and not app.is_admin(p_actor) and app.refresh_usage() = 'danger' then
    perform app.fail('PT507', '저장 공간이 부족합니다. 관리자에게 정리 또는 백업을 요청하세요.');
  end if;
  select is_ai, delegate_of into v_ai from public.profiles where id = p_actor;
  if coalesce(v_ai.is_ai, false) then
    v_extra := jsonb_build_object('by_ai', true, 'delegator', v_ai.delegate_of);
  end if;
  if v_client is not null then
    v_extra := v_extra || jsonb_build_object('via', v_client);
  end if;
  insert into public.change_log (actor_id, entity_type, entity_id, action, summary, reason, build_id, document_id, data)
  values (p_actor, p_entity_type, p_entity_id, p_action, p_summary, nullif(btrim(p_reason), ''), p_build_id, p_document_id,
    case when v_extra = '{}'::jsonb then p_data else v_extra || coalesce(p_data, '{}'::jsonb) end);
  if app.request_header('x-pt-request-id') is not null then
    update app.request_receipts set entity_type = p_entity_type, entity_id = p_entity_id
      where actor_id = p_actor and txid = txid_current();
  end if;
end $$;
