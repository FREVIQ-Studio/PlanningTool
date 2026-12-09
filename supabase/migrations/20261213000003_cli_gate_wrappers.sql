-- v0.5.0 CLI S4: 쓰기 RPC 게이트 래퍼 (docs/DESIGN-ai-cli.md 5.4)
-- 생성 파일. 직접 고치지 말고 `node scripts/gen-gate-wrappers.mjs`로 다시 만든다.
-- 각 RPC의 원래 함수는 app.<이름>__core로 옮기고, 같은 이름·인자·기본값·실행 권한의 public 래퍼가
-- app.pt_gate('<이름>')(능력·AI 실효 역할·AI 쓰기 한도·요청 영수증)를 부른 뒤 원래 함수를 호출한다.

-- ack_document
alter function public.ack_document(p_revision_id bigint) rename to ack_document__core;
alter function public.ack_document__core(p_revision_id bigint) set schema app;
revoke execute on function app.ack_document__core(p_revision_id bigint) from public, anon, authenticated, service_role;
create function public.ack_document(p_revision_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('ack_document');
  perform app.ack_document__core(p_revision_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.ack_document(p_revision_id bigint) from public;
grant execute on function public.ack_document(p_revision_id bigint) to authenticated, service_role;

-- ack_item
alter function public.ack_item(p_item_id bigint, p_revision_id bigint) rename to ack_item__core;
alter function public.ack_item__core(p_item_id bigint, p_revision_id bigint) set schema app;
revoke execute on function app.ack_item__core(p_item_id bigint, p_revision_id bigint) from public, anon, authenticated, service_role;
create function public.ack_item(p_item_id bigint, p_revision_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('ack_item');
  perform app.ack_item__core(p_item_id, p_revision_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.ack_item(p_item_id bigint, p_revision_id bigint) from public;
grant execute on function public.ack_item(p_item_id bigint, p_revision_id bigint) to authenticated, service_role;

-- acquire_edit_lease
alter function public.acquire_edit_lease(p_document_id bigint, p_client_label text) rename to acquire_edit_lease__core;
alter function public.acquire_edit_lease__core(p_document_id bigint, p_client_label text) set schema app;
revoke execute on function app.acquire_edit_lease__core(p_document_id bigint, p_client_label text) from public, anon, authenticated, service_role;
create function public.acquire_edit_lease(p_document_id bigint, p_client_label text DEFAULT 'desktop'::text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('acquire_edit_lease');
  v_result := app.acquire_edit_lease__core(p_document_id, p_client_label);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.acquire_edit_lease(p_document_id bigint, p_client_label text) from public;
grant execute on function public.acquire_edit_lease(p_document_id bigint, p_client_label text) to authenticated, service_role;

-- add_comment
alter function public.add_comment(p_target_type text, p_target_id bigint, p_body text, p_kind text, p_parent_id bigint, p_anchor jsonb) rename to add_comment__core;
alter function public.add_comment__core(p_target_type text, p_target_id bigint, p_body text, p_kind text, p_parent_id bigint, p_anchor jsonb) set schema app;
revoke execute on function app.add_comment__core(p_target_type text, p_target_id bigint, p_body text, p_kind text, p_parent_id bigint, p_anchor jsonb) from public, anon, authenticated, service_role;
create function public.add_comment(p_target_type text, p_target_id bigint, p_body text, p_kind text, p_parent_id bigint, p_anchor jsonb) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('add_comment');
  v_result := app.add_comment__core(p_target_type, p_target_id, p_body, p_kind, p_parent_id, p_anchor);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.add_comment(p_target_type text, p_target_id bigint, p_body text, p_kind text, p_parent_id bigint, p_anchor jsonb) from public;
grant execute on function public.add_comment(p_target_type text, p_target_id bigint, p_body text, p_kind text, p_parent_id bigint, p_anchor jsonb) to authenticated, service_role;

-- add_issue_dependency
alter function public.add_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) rename to add_issue_dependency__core;
alter function public.add_issue_dependency__core(p_blocker_id bigint, p_blocked_id bigint) set schema app;
revoke execute on function app.add_issue_dependency__core(p_blocker_id bigint, p_blocked_id bigint) from public, anon, authenticated, service_role;
create function public.add_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('add_issue_dependency');
  perform app.add_issue_dependency__core(p_blocker_id, p_blocked_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.add_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) from public;
grant execute on function public.add_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) to authenticated, service_role;

-- admin_begin_delete_user
alter function public.admin_begin_delete_user(p_actor uuid, p_target uuid, p_reason text) rename to admin_begin_delete_user__core;
alter function public.admin_begin_delete_user__core(p_actor uuid, p_target uuid, p_reason text) set schema app;
revoke execute on function app.admin_begin_delete_user__core(p_actor uuid, p_target uuid, p_reason text) from public, anon, authenticated, service_role;
create function public.admin_begin_delete_user(p_actor uuid, p_target uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.guard_ai_target(p_actor, p_target);
  v_result := app.admin_begin_delete_user__core(p_actor, p_target, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.admin_begin_delete_user(p_actor uuid, p_target uuid, p_reason text) from public;
grant execute on function public.admin_begin_delete_user(p_actor uuid, p_target uuid, p_reason text) to service_role;

-- admin_begin_password_reset
alter function public.admin_begin_password_reset(p_actor uuid, p_target uuid, p_reason text) rename to admin_begin_password_reset__core;
alter function public.admin_begin_password_reset__core(p_actor uuid, p_target uuid, p_reason text) set schema app;
revoke execute on function app.admin_begin_password_reset__core(p_actor uuid, p_target uuid, p_reason text) from public, anon, authenticated, service_role;
create function public.admin_begin_password_reset(p_actor uuid, p_target uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result uuid;
begin
  perform app.guard_ai_target(p_actor, p_target);
  v_result := app.admin_begin_password_reset__core(p_actor, p_target, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.admin_begin_password_reset(p_actor uuid, p_target uuid, p_reason text) from public;
grant execute on function public.admin_begin_password_reset(p_actor uuid, p_target uuid, p_reason text) to service_role;

-- approve_user_v2
alter function public.approve_user_v2(p jsonb) rename to approve_user_v2__core;
alter function public.approve_user_v2__core(p jsonb) set schema app;
revoke execute on function app.approve_user_v2__core(p jsonb) from public, anon, authenticated, service_role;
create function public.approve_user_v2(p jsonb) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('approve_user_v2');
  perform app.approve_user_v2__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.approve_user_v2(p jsonb) from public;
grant execute on function public.approve_user_v2(p jsonb) to authenticated, service_role;

-- assign_document
alter function public.assign_document(p_item_id bigint, p_document_id bigint, p_revision_id bigint) rename to assign_document__core;
alter function public.assign_document__core(p_item_id bigint, p_document_id bigint, p_revision_id bigint) set schema app;
revoke execute on function app.assign_document__core(p_item_id bigint, p_document_id bigint, p_revision_id bigint) from public, anon, authenticated, service_role;
create function public.assign_document(p_item_id bigint, p_document_id bigint, p_revision_id bigint DEFAULT NULL::bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('assign_document');
  perform app.assign_document__core(p_item_id, p_document_id, p_revision_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.assign_document(p_item_id bigint, p_document_id bigint, p_revision_id bigint) from public;
grant execute on function public.assign_document(p_item_id bigint, p_document_id bigint, p_revision_id bigint) to authenticated, service_role;

-- assign_item_to_build
alter function public.assign_item_to_build(p_item_id bigint, p_build_id bigint, p_category_id bigint, p_reason text) rename to assign_item_to_build__core;
alter function public.assign_item_to_build__core(p_item_id bigint, p_build_id bigint, p_category_id bigint, p_reason text) set schema app;
revoke execute on function app.assign_item_to_build__core(p_item_id bigint, p_build_id bigint, p_category_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.assign_item_to_build(p_item_id bigint, p_build_id bigint, p_category_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('assign_item_to_build');
  perform app.assign_item_to_build__core(p_item_id, p_build_id, p_category_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.assign_item_to_build(p_item_id bigint, p_build_id bigint, p_category_id bigint, p_reason text) from public;
grant execute on function public.assign_item_to_build(p_item_id bigint, p_build_id bigint, p_category_id bigint, p_reason text) to authenticated, service_role;

-- cancel_revision_review
alter function public.cancel_revision_review(p_review_id bigint) rename to cancel_revision_review__core;
alter function public.cancel_revision_review__core(p_review_id bigint) set schema app;
revoke execute on function app.cancel_revision_review__core(p_review_id bigint) from public, anon, authenticated, service_role;
create function public.cancel_revision_review(p_review_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('cancel_revision_review');
  perform app.cancel_revision_review__core(p_review_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.cancel_revision_review(p_review_id bigint) from public;
grant execute on function public.cancel_revision_review(p_review_id bigint) to authenticated, service_role;

-- carry_over_items
alter function public.carry_over_items(p_source_build_id bigint, p_target_build_id bigint, p_item_ids bigint[], p_repin_latest boolean, p_reason text) rename to carry_over_items__core;
alter function public.carry_over_items__core(p_source_build_id bigint, p_target_build_id bigint, p_item_ids bigint[], p_repin_latest boolean, p_reason text) set schema app;
revoke execute on function app.carry_over_items__core(p_source_build_id bigint, p_target_build_id bigint, p_item_ids bigint[], p_repin_latest boolean, p_reason text) from public, anon, authenticated, service_role;
create function public.carry_over_items(p_source_build_id bigint, p_target_build_id bigint, p_item_ids bigint[] DEFAULT NULL::bigint[], p_repin_latest boolean DEFAULT false, p_reason text DEFAULT NULL::text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('carry_over_items');
  v_result := app.carry_over_items__core(p_source_build_id, p_target_build_id, p_item_ids, p_repin_latest, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.carry_over_items(p_source_build_id bigint, p_target_build_id bigint, p_item_ids bigint[], p_repin_latest boolean, p_reason text) from public;
grant execute on function public.carry_over_items(p_source_build_id bigint, p_target_build_id bigint, p_item_ids bigint[], p_repin_latest boolean, p_reason text) to authenticated, service_role;

-- claim_orphans_admin
alter function public.claim_orphans_admin(p_ids uuid[], p_paths text[]) rename to claim_orphans_admin__core;
alter function public.claim_orphans_admin__core(p_ids uuid[], p_paths text[]) set schema app;
revoke execute on function app.claim_orphans_admin__core(p_ids uuid[], p_paths text[]) from public, anon, authenticated, service_role;
create function public.claim_orphans_admin(p_ids uuid[], p_paths text[]) returns SETOF jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('claim_orphans_admin');
  return query select * from app.claim_orphans_admin__core(p_ids, p_paths);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return;
end $w$;
revoke execute on function public.claim_orphans_admin(p_ids uuid[], p_paths text[]) from public;
grant execute on function public.claim_orphans_admin(p_ids uuid[], p_paths text[]) to authenticated, service_role;

-- close_build_v2
alter function public.close_build_v2(p_build_id bigint, p_status text, p_reason text, p_open_issues text, p_next_build_id bigint) rename to close_build_v2__core;
alter function public.close_build_v2__core(p_build_id bigint, p_status text, p_reason text, p_open_issues text, p_next_build_id bigint) set schema app;
revoke execute on function app.close_build_v2__core(p_build_id bigint, p_status text, p_reason text, p_open_issues text, p_next_build_id bigint) from public, anon, authenticated, service_role;
create function public.close_build_v2(p_build_id bigint, p_status text, p_reason text, p_open_issues text DEFAULT 'backlog'::text, p_next_build_id bigint DEFAULT NULL::bigint) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('close_build_v2');
  v_result := app.close_build_v2__core(p_build_id, p_status, p_reason, p_open_issues, p_next_build_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.close_build_v2(p_build_id bigint, p_status text, p_reason text, p_open_issues text, p_next_build_id bigint) from public;
grant execute on function public.close_build_v2(p_build_id bigint, p_status text, p_reason text, p_open_issues text, p_next_build_id bigint) to authenticated, service_role;

-- create_build
alter function public.create_build(p_name text, p_title text, p_description text, p_target_date date, p_copy_categories_from bigint) rename to create_build__core;
alter function public.create_build__core(p_name text, p_title text, p_description text, p_target_date date, p_copy_categories_from bigint) set schema app;
revoke execute on function app.create_build__core(p_name text, p_title text, p_description text, p_target_date date, p_copy_categories_from bigint) from public, anon, authenticated, service_role;
create function public.create_build(p_name text, p_title text DEFAULT NULL::text, p_description text DEFAULT ''::text, p_target_date date DEFAULT NULL::date, p_copy_categories_from bigint DEFAULT NULL::bigint) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('create_build');
  v_result := app.create_build__core(p_name, p_title, p_description, p_target_date, p_copy_categories_from);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.create_build(p_name text, p_title text, p_description text, p_target_date date, p_copy_categories_from bigint) from public;
grant execute on function public.create_build(p_name text, p_title text, p_description text, p_target_date date, p_copy_categories_from bigint) to authenticated, service_role;

-- create_calendar_event
alter function public.create_calendar_event(p jsonb) rename to create_calendar_event__core;
alter function public.create_calendar_event__core(p jsonb) set schema app;
revoke execute on function app.create_calendar_event__core(p jsonb) from public, anon, authenticated, service_role;
create function public.create_calendar_event(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('create_calendar_event');
  v_result := app.create_calendar_event__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.create_calendar_event(p jsonb) from public;
grant execute on function public.create_calendar_event(p jsonb) to authenticated, service_role;

-- create_category
alter function public.create_category(p_build_id bigint, p_name text) rename to create_category__core;
alter function public.create_category__core(p_build_id bigint, p_name text) set schema app;
revoke execute on function app.create_category__core(p_build_id bigint, p_name text) from public, anon, authenticated, service_role;
create function public.create_category(p_build_id bigint, p_name text) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('create_category');
  v_result := app.create_category__core(p_build_id, p_name);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.create_category(p_build_id bigint, p_name text) from public;
grant execute on function public.create_category(p_build_id bigint, p_name text) to authenticated, service_role;

-- create_document_v2
alter function public.create_document_v2(p jsonb) rename to create_document_v2__core;
alter function public.create_document_v2__core(p jsonb) set schema app;
revoke execute on function app.create_document_v2__core(p jsonb) from public, anon, authenticated, service_role;
create function public.create_document_v2(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('create_document_v2');
  v_result := app.create_document_v2__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.create_document_v2(p jsonb) from public;
grant execute on function public.create_document_v2(p jsonb) to authenticated, service_role;

-- create_issue
alter function public.create_issue(p jsonb) rename to create_issue__core;
alter function public.create_issue__core(p jsonb) set schema app;
revoke execute on function app.create_issue__core(p jsonb) from public, anon, authenticated, service_role;
create function public.create_issue(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('create_issue');
  v_result := app.create_issue__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.create_issue(p jsonb) from public;
grant execute on function public.create_issue(p jsonb) to authenticated, service_role;

-- create_issues_from_revision
alter function public.create_issues_from_revision(p jsonb) rename to create_issues_from_revision__core;
alter function public.create_issues_from_revision__core(p jsonb) set schema app;
revoke execute on function app.create_issues_from_revision__core(p jsonb) from public, anon, authenticated, service_role;
create function public.create_issues_from_revision(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('create_issues_from_revision');
  v_result := app.create_issues_from_revision__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.create_issues_from_revision(p jsonb) from public;
grant execute on function public.create_issues_from_revision(p jsonb) to authenticated, service_role;

-- create_item
alter function public.create_item(p_build_id bigint, p_category_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_document_id bigint) rename to create_item__core;
alter function public.create_item__core(p_build_id bigint, p_category_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_document_id bigint) set schema app;
revoke execute on function app.create_item__core(p_build_id bigint, p_category_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_document_id bigint) from public, anon, authenticated, service_role;
create function public.create_item(p_build_id bigint, p_category_id bigint, p_title text, p_discipline text DEFAULT 'common'::text, p_kind text DEFAULT 'feature'::text, p_scope_note text DEFAULT ''::text, p_document_id bigint DEFAULT NULL::bigint) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('create_item');
  v_result := app.create_item__core(p_build_id, p_category_id, p_title, p_discipline, p_kind, p_scope_note, p_document_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.create_item(p_build_id bigint, p_category_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_document_id bigint) from public;
grant execute on function public.create_item(p_build_id bigint, p_category_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_document_id bigint) to authenticated, service_role;

-- decide_revision_review
alter function public.decide_revision_review(p_review_id bigint, p_state text, p_note text) rename to decide_revision_review__core;
alter function public.decide_revision_review__core(p_review_id bigint, p_state text, p_note text) set schema app;
revoke execute on function app.decide_revision_review__core(p_review_id bigint, p_state text, p_note text) from public, anon, authenticated, service_role;
create function public.decide_revision_review(p_review_id bigint, p_state text, p_note text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('decide_revision_review');
  perform app.decide_revision_review__core(p_review_id, p_state, p_note);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.decide_revision_review(p_review_id bigint, p_state text, p_note text) from public;
grant execute on function public.decide_revision_review(p_review_id bigint, p_state text, p_note text) to authenticated, service_role;

-- delete_build_v2
alter function public.delete_build_v2(p_id bigint, p_reason text) rename to delete_build_v2__core;
alter function public.delete_build_v2__core(p_id bigint, p_reason text) set schema app;
revoke execute on function app.delete_build_v2__core(p_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.delete_build_v2(p_id bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('delete_build_v2');
  v_result := app.delete_build_v2__core(p_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.delete_build_v2(p_id bigint, p_reason text) from public;
grant execute on function public.delete_build_v2(p_id bigint, p_reason text) to authenticated, service_role;

-- delete_calendar_event
alter function public.delete_calendar_event(p_id bigint) rename to delete_calendar_event__core;
alter function public.delete_calendar_event__core(p_id bigint) set schema app;
revoke execute on function app.delete_calendar_event__core(p_id bigint) from public, anon, authenticated, service_role;
create function public.delete_calendar_event(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('delete_calendar_event');
  perform app.delete_calendar_event__core(p_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.delete_calendar_event(p_id bigint) from public;
grant execute on function public.delete_calendar_event(p_id bigint) to authenticated, service_role;

-- delete_category_v2
alter function public.delete_category_v2(p_id bigint) rename to delete_category_v2__core;
alter function public.delete_category_v2__core(p_id bigint) set schema app;
revoke execute on function app.delete_category_v2__core(p_id bigint) from public, anon, authenticated, service_role;
create function public.delete_category_v2(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('delete_category_v2');
  v_result := app.delete_category_v2__core(p_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.delete_category_v2(p_id bigint) from public;
grant execute on function public.delete_category_v2(p_id bigint) to authenticated, service_role;

-- delete_comment
alter function public.delete_comment(p_id bigint) rename to delete_comment__core;
alter function public.delete_comment__core(p_id bigint) set schema app;
revoke execute on function app.delete_comment__core(p_id bigint) from public, anon, authenticated, service_role;
create function public.delete_comment(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('delete_comment');
  perform app.delete_comment__core(p_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.delete_comment(p_id bigint) from public;
grant execute on function public.delete_comment(p_id bigint) to authenticated, service_role;

-- delete_doc_template
alter function public.delete_doc_template(p_id bigint) rename to delete_doc_template__core;
alter function public.delete_doc_template__core(p_id bigint) set schema app;
revoke execute on function app.delete_doc_template__core(p_id bigint) from public, anon, authenticated, service_role;
create function public.delete_doc_template(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('delete_doc_template');
  perform app.delete_doc_template__core(p_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.delete_doc_template(p_id bigint) from public;
grant execute on function public.delete_doc_template(p_id bigint) to authenticated, service_role;

-- delete_document_v2
alter function public.delete_document_v2(p_id bigint, p_reason text) rename to delete_document_v2__core;
alter function public.delete_document_v2__core(p_id bigint, p_reason text) set schema app;
revoke execute on function app.delete_document_v2__core(p_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.delete_document_v2(p_id bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('delete_document_v2');
  v_result := app.delete_document_v2__core(p_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.delete_document_v2(p_id bigint, p_reason text) from public;
grant execute on function public.delete_document_v2(p_id bigint, p_reason text) to authenticated, service_role;

-- delete_issue_v2
alter function public.delete_issue_v2(p_id bigint, p_reason text) rename to delete_issue_v2__core;
alter function public.delete_issue_v2__core(p_id bigint, p_reason text) set schema app;
revoke execute on function app.delete_issue_v2__core(p_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.delete_issue_v2(p_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('delete_issue_v2');
  perform app.delete_issue_v2__core(p_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.delete_issue_v2(p_id bigint, p_reason text) from public;
grant execute on function public.delete_issue_v2(p_id bigint, p_reason text) to authenticated, service_role;

-- delete_item_v2
alter function public.delete_item_v2(p_id bigint, p_reason text) rename to delete_item_v2__core;
alter function public.delete_item_v2__core(p_id bigint, p_reason text) set schema app;
revoke execute on function app.delete_item_v2__core(p_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.delete_item_v2(p_id bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('delete_item_v2');
  v_result := app.delete_item_v2__core(p_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.delete_item_v2(p_id bigint, p_reason text) from public;
grant execute on function public.delete_item_v2(p_id bigint, p_reason text) to authenticated, service_role;

-- edit_comment
alter function public.edit_comment(p_id bigint, p_body text) rename to edit_comment__core;
alter function public.edit_comment__core(p_id bigint, p_body text) set schema app;
revoke execute on function app.edit_comment__core(p_id bigint, p_body text) from public, anon, authenticated, service_role;
create function public.edit_comment(p_id bigint, p_body text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('edit_comment');
  perform app.edit_comment__core(p_id, p_body);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.edit_comment(p_id bigint, p_body text) from public;
grant execute on function public.edit_comment(p_id bigint, p_body text) to authenticated, service_role;

-- finish_orphans_admin
alter function public.finish_orphans_admin(p_ids uuid[], p_paths text[]) rename to finish_orphans_admin__core;
alter function public.finish_orphans_admin__core(p_ids uuid[], p_paths text[]) set schema app;
revoke execute on function app.finish_orphans_admin__core(p_ids uuid[], p_paths text[]) from public, anon, authenticated, service_role;
create function public.finish_orphans_admin(p_ids uuid[], p_paths text[]) returns integer
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result integer;
begin
  perform app.pt_gate('finish_orphans_admin');
  v_result := app.finish_orphans_admin__core(p_ids, p_paths);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.finish_orphans_admin(p_ids uuid[], p_paths text[]) from public;
grant execute on function public.finish_orphans_admin(p_ids uuid[], p_paths text[]) to authenticated, service_role;

-- get_admin_badges
alter function public.get_admin_badges() rename to get_admin_badges__core;
alter function public.get_admin_badges__core() set schema app;
revoke execute on function app.get_admin_badges__core() from public, anon, authenticated, service_role;
create function public.get_admin_badges() returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('get_admin_badges');
  v_result := app.get_admin_badges__core();
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.get_admin_badges() from public;
grant execute on function public.get_admin_badges() to authenticated, service_role;

-- get_egress_estimate_admin
alter function public.get_egress_estimate_admin() rename to get_egress_estimate_admin__core;
alter function public.get_egress_estimate_admin__core() set schema app;
revoke execute on function app.get_egress_estimate_admin__core() from public, anon, authenticated, service_role;
create function public.get_egress_estimate_admin() returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('get_egress_estimate_admin');
  v_result := app.get_egress_estimate_admin__core();
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.get_egress_estimate_admin() from public;
grant execute on function public.get_egress_estimate_admin() to authenticated, service_role;

-- get_orphans_admin
alter function public.get_orphans_admin() rename to get_orphans_admin__core;
alter function public.get_orphans_admin__core() set schema app;
revoke execute on function app.get_orphans_admin__core() from public, anon, authenticated, service_role;
create function public.get_orphans_admin() returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('get_orphans_admin');
  v_result := app.get_orphans_admin__core();
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.get_orphans_admin() from public;
grant execute on function public.get_orphans_admin() to authenticated, service_role;

-- get_usage_admin
alter function public.get_usage_admin() rename to get_usage_admin__core;
alter function public.get_usage_admin__core() set schema app;
revoke execute on function app.get_usage_admin__core() from public, anon, authenticated, service_role;
create function public.get_usage_admin() returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('get_usage_admin');
  v_result := app.get_usage_admin__core();
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.get_usage_admin() from public;
grant execute on function public.get_usage_admin() to authenticated, service_role;

-- link_issue_spec
alter function public.link_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) rename to link_issue_spec__core;
alter function public.link_issue_spec__core(p_issue_id bigint, p_expected_version integer, p_document_id bigint) set schema app;
revoke execute on function app.link_issue_spec__core(p_issue_id bigint, p_expected_version integer, p_document_id bigint) from public, anon, authenticated, service_role;
create function public.link_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('link_issue_spec');
  v_result := app.link_issue_spec__core(p_issue_id, p_expected_version, p_document_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.link_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) from public;
grant execute on function public.link_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) to authenticated, service_role;

-- list_ai_delegates_admin
alter function public.list_ai_delegates_admin() rename to list_ai_delegates_admin__core;
alter function public.list_ai_delegates_admin__core() set schema app;
revoke execute on function app.list_ai_delegates_admin__core() from public, anon, authenticated, service_role;
create function public.list_ai_delegates_admin() returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('list_ai_delegates_admin');
  v_result := app.list_ai_delegates_admin__core();
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.list_ai_delegates_admin() from public;
grant execute on function public.list_ai_delegates_admin() to authenticated, service_role;

-- list_users_admin
alter function public.list_users_admin() rename to list_users_admin__core;
alter function public.list_users_admin__core() set schema app;
revoke execute on function app.list_users_admin__core() from public, anon, authenticated, service_role;
create function public.list_users_admin() returns TABLE(id uuid, email text, display_name text, role text, discipline text, status text, must_change_password boolean, created_at timestamp with time zone, approved_at timestamp with time zone, email_confirmed_at timestamp with time zone)
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('list_users_admin');
  return query select * from app.list_users_admin__core();
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return;
end $w$;
revoke execute on function public.list_users_admin() from public;
grant execute on function public.list_users_admin() to authenticated, service_role;

-- mark_entity_seen
alter function public.mark_entity_seen(p_type text, p_id bigint) rename to mark_entity_seen__core;
alter function public.mark_entity_seen__core(p_type text, p_id bigint) set schema app;
revoke execute on function app.mark_entity_seen__core(p_type text, p_id bigint) from public, anon, authenticated, service_role;
create function public.mark_entity_seen(p_type text, p_id bigint) returns timestamp with time zone
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result timestamp with time zone;
begin
  perform app.pt_gate('mark_entity_seen');
  v_result := app.mark_entity_seen__core(p_type, p_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.mark_entity_seen(p_type text, p_id bigint) from public;
grant execute on function public.mark_entity_seen(p_type text, p_id bigint) to authenticated, service_role;

-- mark_notification_read
alter function public.mark_notification_read(p_id bigint) rename to mark_notification_read__core;
alter function public.mark_notification_read__core(p_id bigint) set schema app;
revoke execute on function app.mark_notification_read__core(p_id bigint) from public, anon, authenticated, service_role;
create function public.mark_notification_read(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('mark_notification_read');
  perform app.mark_notification_read__core(p_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.mark_notification_read(p_id bigint) from public;
grant execute on function public.mark_notification_read(p_id bigint) to authenticated, service_role;

-- mark_notifications_seen
alter function public.mark_notifications_seen(p_last_id bigint) rename to mark_notifications_seen__core;
alter function public.mark_notifications_seen__core(p_last_id bigint) set schema app;
revoke execute on function app.mark_notifications_seen__core(p_last_id bigint) from public, anon, authenticated, service_role;
create function public.mark_notifications_seen(p_last_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('mark_notifications_seen');
  perform app.mark_notifications_seen__core(p_last_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.mark_notifications_seen(p_last_id bigint) from public;
grant execute on function public.mark_notifications_seen(p_last_id bigint) to authenticated, service_role;

-- move_category
alter function public.move_category(p_id bigint, p_direction text) rename to move_category__core;
alter function public.move_category__core(p_id bigint, p_direction text) set schema app;
revoke execute on function app.move_category__core(p_id bigint, p_direction text) from public, anon, authenticated, service_role;
create function public.move_category(p_id bigint, p_direction text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('move_category');
  perform app.move_category__core(p_id, p_direction);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.move_category(p_id bigint, p_direction text) from public;
grant execute on function public.move_category(p_id bigint, p_direction text) to authenticated, service_role;

-- move_document
alter function public.move_document(p_id bigint, p_direction text) rename to move_document__core;
alter function public.move_document__core(p_id bigint, p_direction text) set schema app;
revoke execute on function app.move_document__core(p_id bigint, p_direction text) from public, anon, authenticated, service_role;
create function public.move_document(p_id bigint, p_direction text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('move_document');
  perform app.move_document__core(p_id, p_direction);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.move_document(p_id bigint, p_direction text) from public;
grant execute on function public.move_document(p_id bigint, p_direction text) to authenticated, service_role;

-- move_issue
alter function public.move_issue(p_id bigint, p_expected_version integer, p_status text, p_after_id bigint, p_before_id bigint) rename to move_issue__core;
alter function public.move_issue__core(p_id bigint, p_expected_version integer, p_status text, p_after_id bigint, p_before_id bigint) set schema app;
revoke execute on function app.move_issue__core(p_id bigint, p_expected_version integer, p_status text, p_after_id bigint, p_before_id bigint) from public, anon, authenticated, service_role;
create function public.move_issue(p_id bigint, p_expected_version integer, p_status text, p_after_id bigint DEFAULT NULL::bigint, p_before_id bigint DEFAULT NULL::bigint) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('move_issue');
  v_result := app.move_issue__core(p_id, p_expected_version, p_status, p_after_id, p_before_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.move_issue(p_id bigint, p_expected_version integer, p_status text, p_after_id bigint, p_before_id bigint) from public;
grant execute on function public.move_issue(p_id bigint, p_expected_version integer, p_status text, p_after_id bigint, p_before_id bigint) to authenticated, service_role;

-- move_item
alter function public.move_item(p_id bigint, p_direction text, p_category_id bigint) rename to move_item__core;
alter function public.move_item__core(p_id bigint, p_direction text, p_category_id bigint) set schema app;
revoke execute on function app.move_item__core(p_id bigint, p_direction text, p_category_id bigint) from public, anon, authenticated, service_role;
create function public.move_item(p_id bigint, p_direction text DEFAULT NULL::text, p_category_id bigint DEFAULT NULL::bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('move_item');
  perform app.move_item__core(p_id, p_direction, p_category_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.move_item(p_id bigint, p_direction text, p_category_id bigint) from public;
grant execute on function public.move_item(p_id bigint, p_direction text, p_category_id bigint) to authenticated, service_role;

-- publish_document
alter function public.publish_document(p_id bigint, p_rev_no integer, p_publish_note text) rename to publish_document__core;
alter function public.publish_document__core(p_id bigint, p_rev_no integer, p_publish_note text) set schema app;
revoke execute on function app.publish_document__core(p_id bigint, p_rev_no integer, p_publish_note text) from public, anon, authenticated, service_role;
create function public.publish_document(p_id bigint, p_rev_no integer, p_publish_note text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('publish_document');
  v_result := app.publish_document__core(p_id, p_rev_no, p_publish_note);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.publish_document(p_id bigint, p_rev_no integer, p_publish_note text) from public;
grant execute on function public.publish_document(p_id bigint, p_rev_no integer, p_publish_note text) to authenticated, service_role;

-- reassign_issues_admin
alter function public.reassign_issues_admin(p_from_user uuid, p_to_user uuid, p_reason text) rename to reassign_issues_admin__core;
alter function public.reassign_issues_admin__core(p_from_user uuid, p_to_user uuid, p_reason text) set schema app;
revoke execute on function app.reassign_issues_admin__core(p_from_user uuid, p_to_user uuid, p_reason text) from public, anon, authenticated, service_role;
create function public.reassign_issues_admin(p_from_user uuid, p_to_user uuid, p_reason text) returns integer
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result integer;
begin
  perform app.pt_gate('reassign_issues_admin');
  v_result := app.reassign_issues_admin__core(p_from_user, p_to_user, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.reassign_issues_admin(p_from_user uuid, p_to_user uuid, p_reason text) from public;
grant execute on function public.reassign_issues_admin(p_from_user uuid, p_to_user uuid, p_reason text) to authenticated, service_role;

-- register_attachment
alter function public.register_attachment(p_document_id bigint, p_storage_path text, p_original_name text) rename to register_attachment__core;
alter function public.register_attachment__core(p_document_id bigint, p_storage_path text, p_original_name text) set schema app;
revoke execute on function app.register_attachment__core(p_document_id bigint, p_storage_path text, p_original_name text) from public, anon, authenticated, service_role;
create function public.register_attachment(p_document_id bigint, p_storage_path text, p_original_name text) returns uuid
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result uuid;
begin
  perform app.pt_gate('register_attachment');
  v_result := app.register_attachment__core(p_document_id, p_storage_path, p_original_name);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.register_attachment(p_document_id bigint, p_storage_path text, p_original_name text) from public;
grant execute on function public.register_attachment(p_document_id bigint, p_storage_path text, p_original_name text) to authenticated, service_role;

-- register_issue_attachment
alter function public.register_issue_attachment(p_issue_id bigint, p_storage_path text, p_original_name text) rename to register_issue_attachment__core;
alter function public.register_issue_attachment__core(p_issue_id bigint, p_storage_path text, p_original_name text) set schema app;
revoke execute on function app.register_issue_attachment__core(p_issue_id bigint, p_storage_path text, p_original_name text) from public, anon, authenticated, service_role;
create function public.register_issue_attachment(p_issue_id bigint, p_storage_path text, p_original_name text) returns uuid
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result uuid;
begin
  perform app.pt_gate('register_issue_attachment');
  v_result := app.register_issue_attachment__core(p_issue_id, p_storage_path, p_original_name);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.register_issue_attachment(p_issue_id bigint, p_storage_path text, p_original_name text) from public;
grant execute on function public.register_issue_attachment(p_issue_id bigint, p_storage_path text, p_original_name text) to authenticated, service_role;

-- release_edit_lease
alter function public.release_edit_lease(p_document_id bigint, p_token uuid) rename to release_edit_lease__core;
alter function public.release_edit_lease__core(p_document_id bigint, p_token uuid) set schema app;
revoke execute on function app.release_edit_lease__core(p_document_id bigint, p_token uuid) from public, anon, authenticated, service_role;
create function public.release_edit_lease(p_document_id bigint, p_token uuid) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('release_edit_lease');
  perform app.release_edit_lease__core(p_document_id, p_token);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.release_edit_lease(p_document_id bigint, p_token uuid) from public;
grant execute on function public.release_edit_lease(p_document_id bigint, p_token uuid) to authenticated, service_role;

-- remove_issue_dependency
alter function public.remove_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) rename to remove_issue_dependency__core;
alter function public.remove_issue_dependency__core(p_blocker_id bigint, p_blocked_id bigint) set schema app;
revoke execute on function app.remove_issue_dependency__core(p_blocker_id bigint, p_blocked_id bigint) from public, anon, authenticated, service_role;
create function public.remove_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('remove_issue_dependency');
  perform app.remove_issue_dependency__core(p_blocker_id, p_blocked_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.remove_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) from public;
grant execute on function public.remove_issue_dependency(p_blocker_id bigint, p_blocked_id bigint) to authenticated, service_role;

-- rename_build
alter function public.rename_build(p_id bigint, p_name text, p_reason text) rename to rename_build__core;
alter function public.rename_build__core(p_id bigint, p_name text, p_reason text) set schema app;
revoke execute on function app.rename_build__core(p_id bigint, p_name text, p_reason text) from public, anon, authenticated, service_role;
create function public.rename_build(p_id bigint, p_name text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('rename_build');
  perform app.rename_build__core(p_id, p_name, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.rename_build(p_id bigint, p_name text, p_reason text) from public;
grant execute on function public.rename_build(p_id bigint, p_name text, p_reason text) to authenticated, service_role;

-- rename_category
alter function public.rename_category(p_id bigint, p_name text) rename to rename_category__core;
alter function public.rename_category__core(p_id bigint, p_name text) set schema app;
revoke execute on function app.rename_category__core(p_id bigint, p_name text) from public, anon, authenticated, service_role;
create function public.rename_category(p_id bigint, p_name text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('rename_category');
  perform app.rename_category__core(p_id, p_name);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.rename_category(p_id bigint, p_name text) from public;
grant execute on function public.rename_category(p_id bigint, p_name text) to authenticated, service_role;

-- renew_edit_lease
alter function public.renew_edit_lease(p_document_id bigint, p_token uuid) rename to renew_edit_lease__core;
alter function public.renew_edit_lease__core(p_document_id bigint, p_token uuid) set schema app;
revoke execute on function app.renew_edit_lease__core(p_document_id bigint, p_token uuid) from public, anon, authenticated, service_role;
create function public.renew_edit_lease(p_document_id bigint, p_token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('renew_edit_lease');
  v_result := app.renew_edit_lease__core(p_document_id, p_token);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.renew_edit_lease(p_document_id bigint, p_token uuid) from public;
grant execute on function public.renew_edit_lease(p_document_id bigint, p_token uuid) to authenticated, service_role;

-- reorder_categories
alter function public.reorder_categories(p_build_id bigint, p_ids bigint[]) rename to reorder_categories__core;
alter function public.reorder_categories__core(p_build_id bigint, p_ids bigint[]) set schema app;
revoke execute on function app.reorder_categories__core(p_build_id bigint, p_ids bigint[]) from public, anon, authenticated, service_role;
create function public.reorder_categories(p_build_id bigint, p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('reorder_categories');
  perform app.reorder_categories__core(p_build_id, p_ids);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.reorder_categories(p_build_id bigint, p_ids bigint[]) from public;
grant execute on function public.reorder_categories(p_build_id bigint, p_ids bigint[]) to authenticated, service_role;

-- reorder_doc_templates
alter function public.reorder_doc_templates(p_ids bigint[]) rename to reorder_doc_templates__core;
alter function public.reorder_doc_templates__core(p_ids bigint[]) set schema app;
revoke execute on function app.reorder_doc_templates__core(p_ids bigint[]) from public, anon, authenticated, service_role;
create function public.reorder_doc_templates(p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('reorder_doc_templates');
  perform app.reorder_doc_templates__core(p_ids);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.reorder_doc_templates(p_ids bigint[]) from public;
grant execute on function public.reorder_doc_templates(p_ids bigint[]) to authenticated, service_role;

-- reorder_documents
alter function public.reorder_documents(p_parent_id bigint, p_ids bigint[]) rename to reorder_documents__core;
alter function public.reorder_documents__core(p_parent_id bigint, p_ids bigint[]) set schema app;
revoke execute on function app.reorder_documents__core(p_parent_id bigint, p_ids bigint[]) from public, anon, authenticated, service_role;
create function public.reorder_documents(p_parent_id bigint, p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('reorder_documents');
  perform app.reorder_documents__core(p_parent_id, p_ids);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.reorder_documents(p_parent_id bigint, p_ids bigint[]) from public;
grant execute on function public.reorder_documents(p_parent_id bigint, p_ids bigint[]) to authenticated, service_role;

-- reorder_items
alter function public.reorder_items(p_build_id bigint, p_category_id bigint, p_ids bigint[]) rename to reorder_items__core;
alter function public.reorder_items__core(p_build_id bigint, p_category_id bigint, p_ids bigint[]) set schema app;
revoke execute on function app.reorder_items__core(p_build_id bigint, p_category_id bigint, p_ids bigint[]) from public, anon, authenticated, service_role;
create function public.reorder_items(p_build_id bigint, p_category_id bigint, p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('reorder_items');
  perform app.reorder_items__core(p_build_id, p_category_id, p_ids);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.reorder_items(p_build_id bigint, p_category_id bigint, p_ids bigint[]) from public;
grant execute on function public.reorder_items(p_build_id bigint, p_category_id bigint, p_ids bigint[]) to authenticated, service_role;

-- repin_issue_spec
alter function public.repin_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) rename to repin_issue_spec__core;
alter function public.repin_issue_spec__core(p_issue_id bigint, p_expected_version integer, p_document_id bigint) set schema app;
revoke execute on function app.repin_issue_spec__core(p_issue_id bigint, p_expected_version integer, p_document_id bigint) from public, anon, authenticated, service_role;
create function public.repin_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('repin_issue_spec');
  v_result := app.repin_issue_spec__core(p_issue_id, p_expected_version, p_document_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.repin_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) from public;
grant execute on function public.repin_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) to authenticated, service_role;

-- repin_item
alter function public.repin_item(p_item_id bigint, p_revision_id bigint, p_expected_revision_id bigint, p_reason text) rename to repin_item__core;
alter function public.repin_item__core(p_item_id bigint, p_revision_id bigint, p_expected_revision_id bigint, p_reason text) set schema app;
revoke execute on function app.repin_item__core(p_item_id bigint, p_revision_id bigint, p_expected_revision_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.repin_item(p_item_id bigint, p_revision_id bigint, p_expected_revision_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('repin_item');
  perform app.repin_item__core(p_item_id, p_revision_id, p_expected_revision_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.repin_item(p_item_id bigint, p_revision_id bigint, p_expected_revision_id bigint, p_reason text) from public;
grant execute on function public.repin_item(p_item_id bigint, p_revision_id bigint, p_expected_revision_id bigint, p_reason text) to authenticated, service_role;

-- request_item_ack
alter function public.request_item_ack(p_item_id bigint, p_revision_id bigint) rename to request_item_ack__core;
alter function public.request_item_ack__core(p_item_id bigint, p_revision_id bigint) set schema app;
revoke execute on function app.request_item_ack__core(p_item_id bigint, p_revision_id bigint) from public, anon, authenticated, service_role;
create function public.request_item_ack(p_item_id bigint, p_revision_id bigint) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('request_item_ack');
  perform app.request_item_ack__core(p_item_id, p_revision_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.request_item_ack(p_item_id bigint, p_revision_id bigint) from public;
grant execute on function public.request_item_ack(p_item_id bigint, p_revision_id bigint) to authenticated, service_role;

-- request_revision_review
alter function public.request_revision_review(p jsonb) rename to request_revision_review__core;
alter function public.request_revision_review__core(p jsonb) set schema app;
revoke execute on function app.request_revision_review__core(p jsonb) from public, anon, authenticated, service_role;
create function public.request_revision_review(p jsonb) returns integer
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result integer;
begin
  perform app.pt_gate('request_revision_review');
  v_result := app.request_revision_review__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.request_revision_review(p jsonb) from public;
grant execute on function public.request_revision_review(p jsonb) to authenticated, service_role;

-- restore_document
alter function public.restore_document(p_id bigint, p_reason text) rename to restore_document__core;
alter function public.restore_document__core(p_id bigint, p_reason text) set schema app;
revoke execute on function app.restore_document__core(p_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.restore_document(p_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('restore_document');
  perform app.restore_document__core(p_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.restore_document(p_id bigint, p_reason text) from public;
grant execute on function public.restore_document(p_id bigint, p_reason text) to authenticated, service_role;

-- save_discipline_settings
alter function public.save_discipline_settings(p jsonb) rename to save_discipline_settings__core;
alter function public.save_discipline_settings__core(p jsonb) set schema app;
revoke execute on function app.save_discipline_settings__core(p jsonb) from public, anon, authenticated, service_role;
create function public.save_discipline_settings(p jsonb) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('save_discipline_settings');
  perform app.save_discipline_settings__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.save_discipline_settings(p jsonb) from public;
grant execute on function public.save_discipline_settings(p jsonb) to authenticated, service_role;

-- save_doc_template
alter function public.save_doc_template(p jsonb) rename to save_doc_template__core;
alter function public.save_doc_template__core(p jsonb) set schema app;
revoke execute on function app.save_doc_template__core(p jsonb) from public, anon, authenticated, service_role;
create function public.save_doc_template(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result bigint;
begin
  perform app.pt_gate('save_doc_template');
  v_result := app.save_doc_template__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.save_doc_template(p jsonb) from public;
grant execute on function public.save_doc_template(p jsonb) to authenticated, service_role;

-- save_document_v2
alter function public.save_document_v2(p jsonb) rename to save_document_v2__core;
alter function public.save_document_v2__core(p jsonb) set schema app;
revoke execute on function app.save_document_v2__core(p jsonb) from public, anon, authenticated, service_role;
create function public.save_document_v2(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('save_document_v2');
  v_result := app.save_document_v2__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.save_document_v2(p jsonb) from public;
grant execute on function public.save_document_v2(p jsonb) to authenticated, service_role;

-- save_my_notification_prefs
alter function public.save_my_notification_prefs(p jsonb) rename to save_my_notification_prefs__core;
alter function public.save_my_notification_prefs__core(p jsonb) set schema app;
revoke execute on function app.save_my_notification_prefs__core(p jsonb) from public, anon, authenticated, service_role;
create function public.save_my_notification_prefs(p jsonb) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('save_my_notification_prefs');
  perform app.save_my_notification_prefs__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.save_my_notification_prefs(p jsonb) from public;
grant execute on function public.save_my_notification_prefs(p jsonb) to authenticated, service_role;

-- set_ai_delegate
alter function public.set_ai_delegate(p_ai_user uuid, p_delegate uuid, p_reason text) rename to set_ai_delegate__core;
alter function public.set_ai_delegate__core(p_ai_user uuid, p_delegate uuid, p_reason text) set schema app;
revoke execute on function app.set_ai_delegate__core(p_ai_user uuid, p_delegate uuid, p_reason text) from public, anon, authenticated, service_role;
create function public.set_ai_delegate(p_ai_user uuid, p_delegate uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('set_ai_delegate');
  perform app.set_ai_delegate__core(p_ai_user, p_delegate, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.set_ai_delegate(p_ai_user uuid, p_delegate uuid, p_reason text) from public;
grant execute on function public.set_ai_delegate(p_ai_user uuid, p_delegate uuid, p_reason text) to authenticated, service_role;

-- set_build_status
alter function public.set_build_status(p_id bigint, p_status text, p_reason text) rename to set_build_status__core;
alter function public.set_build_status__core(p_id bigint, p_status text, p_reason text) set schema app;
revoke execute on function app.set_build_status__core(p_id bigint, p_status text, p_reason text) from public, anon, authenticated, service_role;
create function public.set_build_status(p_id bigint, p_status text, p_reason text DEFAULT NULL::text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('set_build_status');
  v_result := app.set_build_status__core(p_id, p_status, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.set_build_status(p_id bigint, p_status text, p_reason text) from public;
grant execute on function public.set_build_status(p_id bigint, p_status text, p_reason text) to authenticated, service_role;

-- set_comment_resolved
alter function public.set_comment_resolved(p_id bigint, p_resolved boolean) rename to set_comment_resolved__core;
alter function public.set_comment_resolved__core(p_id bigint, p_resolved boolean) set schema app;
revoke execute on function app.set_comment_resolved__core(p_id bigint, p_resolved boolean) from public, anon, authenticated, service_role;
create function public.set_comment_resolved(p_id bigint, p_resolved boolean) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('set_comment_resolved');
  perform app.set_comment_resolved__core(p_id, p_resolved);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.set_comment_resolved(p_id bigint, p_resolved boolean) from public;
grant execute on function public.set_comment_resolved(p_id bigint, p_resolved boolean) to authenticated, service_role;

-- set_issue_build
alter function public.set_issue_build(p_id bigint, p_expected_version integer, p_build_id bigint, p_item_id bigint, p_reason text) rename to set_issue_build__core;
alter function public.set_issue_build__core(p_id bigint, p_expected_version integer, p_build_id bigint, p_item_id bigint, p_reason text) set schema app;
revoke execute on function app.set_issue_build__core(p_id bigint, p_expected_version integer, p_build_id bigint, p_item_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.set_issue_build(p_id bigint, p_expected_version integer, p_build_id bigint, p_item_id bigint DEFAULT NULL::bigint, p_reason text DEFAULT NULL::text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('set_issue_build');
  v_result := app.set_issue_build__core(p_id, p_expected_version, p_build_id, p_item_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.set_issue_build(p_id bigint, p_expected_version integer, p_build_id bigint, p_item_id bigint, p_reason text) from public;
grant execute on function public.set_issue_build(p_id bigint, p_expected_version integer, p_build_id bigint, p_item_id bigint, p_reason text) to authenticated, service_role;

-- set_item_external_link
alter function public.set_item_external_link(p_item_id bigint, p_url text, p_key text) rename to set_item_external_link__core;
alter function public.set_item_external_link__core(p_item_id bigint, p_url text, p_key text) set schema app;
revoke execute on function app.set_item_external_link__core(p_item_id bigint, p_url text, p_key text) from public, anon, authenticated, service_role;
create function public.set_item_external_link(p_item_id bigint, p_url text, p_key text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('set_item_external_link');
  perform app.set_item_external_link__core(p_item_id, p_url, p_key);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.set_item_external_link(p_item_id bigint, p_url text, p_key text) from public;
grant execute on function public.set_item_external_link(p_item_id bigint, p_url text, p_key text) to authenticated, service_role;

-- set_signup_code
alter function public.set_signup_code(p_code text) rename to set_signup_code__core;
alter function public.set_signup_code__core(p_code text) set schema app;
revoke execute on function app.set_signup_code__core(p_code text) from public, anon, authenticated, service_role;
create function public.set_signup_code(p_code text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('set_signup_code');
  perform app.set_signup_code__core(p_code);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.set_signup_code(p_code text) from public;
grant execute on function public.set_signup_code(p_code text) to authenticated, service_role;

-- set_user_role
alter function public.set_user_role(p_user_id uuid, p_role text, p_reason text) rename to set_user_role__core;
alter function public.set_user_role__core(p_user_id uuid, p_role text, p_reason text) set schema app;
revoke execute on function app.set_user_role__core(p_user_id uuid, p_role text, p_reason text) from public, anon, authenticated, service_role;
create function public.set_user_role(p_user_id uuid, p_role text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('set_user_role');
  perform app.guard_ai_target(null, p_user_id);
  perform app.set_user_role__core(p_user_id, p_role, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.set_user_role(p_user_id uuid, p_role text, p_reason text) from public;
grant execute on function public.set_user_role(p_user_id uuid, p_role text, p_reason text) to authenticated, service_role;

-- set_user_status
alter function public.set_user_status(p_user_id uuid, p_status text, p_reason text) rename to set_user_status__core;
alter function public.set_user_status__core(p_user_id uuid, p_status text, p_reason text) set schema app;
revoke execute on function app.set_user_status__core(p_user_id uuid, p_status text, p_reason text) from public, anon, authenticated, service_role;
create function public.set_user_status(p_user_id uuid, p_status text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('set_user_status');
  perform app.guard_ai_target(null, p_user_id);
  perform app.set_user_status__core(p_user_id, p_status, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.set_user_status(p_user_id uuid, p_status text, p_reason text) from public;
grant execute on function public.set_user_status(p_user_id uuid, p_status text, p_reason text) to authenticated, service_role;

-- take_over_edit_lease
alter function public.take_over_edit_lease(p_document_id bigint, p_reason text, p_client_label text) rename to take_over_edit_lease__core;
alter function public.take_over_edit_lease__core(p_document_id bigint, p_reason text, p_client_label text) set schema app;
revoke execute on function app.take_over_edit_lease__core(p_document_id bigint, p_reason text, p_client_label text) from public, anon, authenticated, service_role;
create function public.take_over_edit_lease(p_document_id bigint, p_reason text, p_client_label text DEFAULT 'desktop'::text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('take_over_edit_lease');
  v_result := app.take_over_edit_lease__core(p_document_id, p_reason, p_client_label);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.take_over_edit_lease(p_document_id bigint, p_reason text, p_client_label text) from public;
grant execute on function public.take_over_edit_lease(p_document_id bigint, p_reason text, p_client_label text) to authenticated, service_role;

-- unassign_document
alter function public.unassign_document(p_item_id bigint, p_reason text) rename to unassign_document__core;
alter function public.unassign_document__core(p_item_id bigint, p_reason text) set schema app;
revoke execute on function app.unassign_document__core(p_item_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.unassign_document(p_item_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('unassign_document');
  perform app.unassign_document__core(p_item_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.unassign_document(p_item_id bigint, p_reason text) from public;
grant execute on function public.unassign_document(p_item_id bigint, p_reason text) to authenticated, service_role;

-- unassign_item_from_build
alter function public.unassign_item_from_build(p_item_id bigint, p_reason text) rename to unassign_item_from_build__core;
alter function public.unassign_item_from_build__core(p_item_id bigint, p_reason text) set schema app;
revoke execute on function app.unassign_item_from_build__core(p_item_id bigint, p_reason text) from public, anon, authenticated, service_role;
create function public.unassign_item_from_build(p_item_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('unassign_item_from_build');
  perform app.unassign_item_from_build__core(p_item_id, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.unassign_item_from_build(p_item_id bigint, p_reason text) from public;
grant execute on function public.unassign_item_from_build(p_item_id bigint, p_reason text) to authenticated, service_role;

-- unlink_issue_spec
alter function public.unlink_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) rename to unlink_issue_spec__core;
alter function public.unlink_issue_spec__core(p_issue_id bigint, p_expected_version integer, p_document_id bigint) set schema app;
revoke execute on function app.unlink_issue_spec__core(p_issue_id bigint, p_expected_version integer, p_document_id bigint) from public, anon, authenticated, service_role;
create function public.unlink_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('unlink_issue_spec');
  v_result := app.unlink_issue_spec__core(p_issue_id, p_expected_version, p_document_id);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.unlink_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) from public;
grant execute on function public.unlink_issue_spec(p_issue_id bigint, p_expected_version integer, p_document_id bigint) to authenticated, service_role;

-- update_app_meta_v2
alter function public.update_app_meta_v2(p jsonb) rename to update_app_meta_v2__core;
alter function public.update_app_meta_v2__core(p jsonb) set schema app;
revoke execute on function app.update_app_meta_v2__core(p jsonb) from public, anon, authenticated, service_role;
create function public.update_app_meta_v2(p jsonb) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('update_app_meta_v2');
  perform app.update_app_meta_v2__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.update_app_meta_v2(p jsonb) from public;
grant execute on function public.update_app_meta_v2(p jsonb) to authenticated, service_role;

-- update_build_v2
alter function public.update_build_v2(p jsonb) rename to update_build_v2__core;
alter function public.update_build_v2__core(p jsonb) set schema app;
revoke execute on function app.update_build_v2__core(p jsonb) from public, anon, authenticated, service_role;
create function public.update_build_v2(p jsonb) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('update_build_v2');
  perform app.update_build_v2__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.update_build_v2(p jsonb) from public;
grant execute on function public.update_build_v2(p jsonb) to authenticated, service_role;

-- update_calendar_event
alter function public.update_calendar_event(p_id bigint, p jsonb) rename to update_calendar_event__core;
alter function public.update_calendar_event__core(p_id bigint, p jsonb) set schema app;
revoke execute on function app.update_calendar_event__core(p_id bigint, p jsonb) from public, anon, authenticated, service_role;
create function public.update_calendar_event(p_id bigint, p jsonb) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('update_calendar_event');
  perform app.update_calendar_event__core(p_id, p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.update_calendar_event(p_id bigint, p jsonb) from public;
grant execute on function public.update_calendar_event(p_id bigint, p jsonb) to authenticated, service_role;

-- update_document_meta
alter function public.update_document_meta(p_id bigint, p_parent_id bigint, p_discipline text) rename to update_document_meta__core;
alter function public.update_document_meta__core(p_id bigint, p_parent_id bigint, p_discipline text) set schema app;
revoke execute on function app.update_document_meta__core(p_id bigint, p_parent_id bigint, p_discipline text) from public, anon, authenticated, service_role;
create function public.update_document_meta(p_id bigint, p_parent_id bigint, p_discipline text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('update_document_meta');
  perform app.update_document_meta__core(p_id, p_parent_id, p_discipline);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.update_document_meta(p_id bigint, p_parent_id bigint, p_discipline text) from public;
grant execute on function public.update_document_meta(p_id bigint, p_parent_id bigint, p_discipline text) to authenticated, service_role;

-- update_document_meta_v2
alter function public.update_document_meta_v2(p jsonb) rename to update_document_meta_v2__core;
alter function public.update_document_meta_v2__core(p jsonb) set schema app;
revoke execute on function app.update_document_meta_v2__core(p jsonb) from public, anon, authenticated, service_role;
create function public.update_document_meta_v2(p jsonb) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('update_document_meta_v2');
  perform app.update_document_meta_v2__core(p);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.update_document_meta_v2(p jsonb) from public;
grant execute on function public.update_document_meta_v2(p jsonb) to authenticated, service_role;

-- update_issue
alter function public.update_issue(p_id bigint, p_expected_version integer, p_patch jsonb, p_reason text) rename to update_issue__core;
alter function public.update_issue__core(p_id bigint, p_expected_version integer, p_patch jsonb, p_reason text) set schema app;
revoke execute on function app.update_issue__core(p_id bigint, p_expected_version integer, p_patch jsonb, p_reason text) from public, anon, authenticated, service_role;
create function public.update_issue(p_id bigint, p_expected_version integer, p_patch jsonb, p_reason text DEFAULT NULL::text) returns jsonb
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
  v_result jsonb;
begin
  perform app.pt_gate('update_issue');
  v_result := app.update_issue__core(p_id, p_expected_version, p_patch, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
  return v_result;
end $w$;
revoke execute on function public.update_issue(p_id bigint, p_expected_version integer, p_patch jsonb, p_reason text) from public;
grant execute on function public.update_issue(p_id bigint, p_expected_version integer, p_patch jsonb, p_reason text) to authenticated, service_role;

-- update_item
alter function public.update_item(p_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_status text, p_reason text) rename to update_item__core;
alter function public.update_item__core(p_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_status text, p_reason text) set schema app;
revoke execute on function app.update_item__core(p_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_status text, p_reason text) from public, anon, authenticated, service_role;
create function public.update_item(p_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_status text, p_reason text DEFAULT NULL::text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('update_item');
  perform app.update_item__core(p_id, p_title, p_discipline, p_kind, p_scope_note, p_status, p_reason);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.update_item(p_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_status text, p_reason text) from public;
grant execute on function public.update_item(p_id bigint, p_title text, p_discipline text, p_kind text, p_scope_note text, p_status text, p_reason text) to authenticated, service_role;

-- update_my_profile
alter function public.update_my_profile(p_display_name text) rename to update_my_profile__core;
alter function public.update_my_profile__core(p_display_name text) set schema app;
revoke execute on function app.update_my_profile__core(p_display_name text) from public, anon, authenticated, service_role;
create function public.update_my_profile(p_display_name text) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('update_my_profile');
  perform app.update_my_profile__core(p_display_name);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.update_my_profile(p_display_name text) from public;
grant execute on function public.update_my_profile(p_display_name text) to authenticated, service_role;

-- watch_issue
alter function public.watch_issue(p_issue_id bigint, p_watch boolean) rename to watch_issue__core;
alter function public.watch_issue__core(p_issue_id bigint, p_watch boolean) set schema app;
revoke execute on function app.watch_issue__core(p_issue_id bigint, p_watch boolean) from public, anon, authenticated, service_role;
create function public.watch_issue(p_issue_id bigint, p_watch boolean) returns void
language plpgsql security definer set search_path = '' as $w$
declare
  v_prev text := current_setting('pt.ai_role', true);
begin
  perform app.pt_gate('watch_issue');
  perform app.watch_issue__core(p_issue_id, p_watch);
  perform set_config('pt.ai_role', coalesce(v_prev, ''), true);
end $w$;
revoke execute on function public.watch_issue(p_issue_id bigint, p_watch boolean) from public;
grant execute on function public.watch_issue(p_issue_id bigint, p_watch boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
