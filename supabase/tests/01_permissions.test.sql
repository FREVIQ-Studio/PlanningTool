-- 권한 허용 목록 검사 (DESIGN 3.4, 7.2)
select plan(11);

-- 확장(pgtap, pg_trgm 등)에 속한 함수는 제외하고 public·app 함수만 본다
create temp view fn as
select p.oid, n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as sig
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'app')
  and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');

select is(
  array(select sig from fn where has_function_privilege('anon', oid, 'execute') order by sig collate "C"),
  array['public.ping()'],
  'anon이 실행할 수 있는 함수는 ping 하나뿐'
);

select is(
  array(select sig from fn where has_function_privilege('authenticated', oid, 'execute') and sig like 'app.%' order by sig collate "C"),
  array['app.ai_upload_allowed()', 'app.can_read_own_profile()', 'app.is_member()', 'app.is_orphan_object(text)', 'app.like_pattern(text)', 'app.like_prefix(text)', 'app.my_role()', 'app.read_usage_level()', 'app.title_rank(text, text)', 'app.valid_attachment_path(text)', 'app.valid_issue_attachment_path(text)', 'app.valid_playtest_attachment_path(text)'],
  'authenticated가 실행할 수 있는 app 함수는 RLS·검색·사용량 조회용'
);

select ok(
  not has_function_privilege('authenticated', 'app.bootstrap_admin(text)', 'execute')
  and not has_function_privilege('service_role', 'app.bootstrap_admin(text)', 'execute'),
  'bootstrap_admin은 postgres만'
);

select ok(
  not has_function_privilege('authenticated', 'public.admin_mark_password_reset(uuid, uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.admin_mark_password_reset(uuid, uuid, text)', 'execute'),
  'admin_mark_password_reset은 service_role(Edge Function)만'
);

select ok(
  not has_function_privilege('authenticated', 'app.log(uuid, text, text, text, text, text, bigint, bigint, jsonb)', 'execute'),
  'app.log는 클라이언트가 직접 부를 수 없음'
);

select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v', 'p')
     and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
     and (has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update')
          or has_table_privilege('authenticated', c.oid, 'delete') or has_table_privilege('authenticated', c.oid, 'truncate')
          or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update')
          or has_table_privilege('anon', c.oid, 'delete') or has_table_privilege('anon', c.oid, 'truncate'))),
  0,
  'anon·authenticated는 public 테이블·뷰에 쓰기 권한이 없음'
);

select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v')
     and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e') and has_table_privilege('anon', c.oid, 'select')),
  0,
  'anon은 public 테이블·뷰를 읽을 수 없음'
);

select ok(
  not has_column_privilege('authenticated', 'public.profiles', 'must_change_password', 'select')
  and not has_table_privilege('authenticated', 'public.app_settings', 'select'),
  'profiles 관리 칸과 app_settings는 직접 읽을 수 없음'
);

select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
     and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')),
  0,
  '모든 public 테이블에 RLS가 켜져 있음'
);

select is(
  array(select sig from fn where has_function_privilege('authenticated', oid, 'execute') and sig like 'public.%' order by sig collate "C"),
  array(select sig from (
  -- 0단계
  values
    ('public.ping()'),
    ('public.get_my_profile()'),
    ('public.update_my_profile(text)'),
    ('public.clear_must_change_password()'),
    ('public.list_users_admin()'),
    ('public.approve_user(uuid, text, text)'),
    ('public.set_user_role(uuid, text, text)'),
    ('public.set_user_status(uuid, text, text)'),
    ('public.set_signup_code(text)'),
    ('public.get_admin_badges()'),
    ('public.get_usage_admin()'),
    ('public.update_app_meta(text, text, text, text)'),
    ('public.record_backup()'),
    ('public.get_home()'),
    ('public.search(text)'),
    ('public.create_document(bigint, text, text, text)'),
    ('public.save_document(bigint, integer, text, text, text)'),
    ('public.publish_document(bigint, integer, text)'),
    ('public.update_document_meta(bigint, bigint, text)'),
    ('public.move_document(bigint, text)'),
    ('public.delete_document(bigint, text)'),
    ('public.restore_document(bigint, text)'),
    ('public.register_attachment(bigint, text, text)'),
    ('public.create_build(text, text, text, date, bigint)'),
    ('public.update_build(bigint, text, text, date)'),
    ('public.rename_build(bigint, text, text)'),
    ('public.set_build_status(bigint, text, text)'),
    ('public.delete_build(bigint)'),
    ('public.create_category(bigint, text)'),
    ('public.rename_category(bigint, text)'),
    ('public.delete_category(bigint)'),
    ('public.move_category(bigint, text)'),
    ('public.create_item(bigint, bigint, text, text, text, text, bigint)'),
    ('public.update_item(bigint, text, text, text, text, text, text)'),
    ('public.move_item(bigint, text, bigint)'),
    ('public.assign_item_to_build(bigint, bigint, bigint, text)'),
    ('public.unassign_item_from_build(bigint, text)'),
    ('public.delete_item(bigint, text)'),
    ('public.assign_document(bigint, bigint, bigint)'),
    ('public.repin_item(bigint, bigint, bigint, text)'),
    ('public.unassign_document(bigint, text)'),
    ('public.carry_over_items(bigint, bigint, bigint[], boolean, text)'),
    ('public.verify_restored_attachment(text)'),
    ('public.item_doc_history(bigint)'),
    ('public.approve_user_v2(jsonb)'),
    ('public.set_ai_delegate(uuid, uuid, text)'),
    ('public.record_backup_v2(text)'),
    ('public.update_app_meta_v2(jsonb)'),
    ('public.create_document_v2(jsonb)'),
    ('public.save_document_v2(jsonb)'),
    ('public.add_comment(text, bigint, text, text, bigint, jsonb)'),
    ('public.edit_comment(bigint, text)'),
    ('public.delete_comment(bigint)'),
    ('public.set_comment_resolved(bigint, boolean)'),
    ('public.get_sync_state(bigint)')
  -- end of section



  -- 레인 A (이 앞에 쉼표와 시그니처를 추가)
    , ('public.get_notifications(bigint, integer)')
    , ('public.mark_notifications_seen(bigint)')
    , ('public.get_doc_backlinks(bigint)')
    , ('public.ack_item(bigint, bigint)')
    , ('public.ack_document(bigint)')
    , ('public.get_ack_state(bigint, bigint)')
    , ('public.request_item_ack(bigint, bigint)')
    , ('public.set_item_external_link(bigint, text, text)')
    , ('public.get_build_export(bigint)')
    , ('public.get_dashboard_series(bigint)')
    , ('public.get_lane_a_counts(bigint)')
    , ('public.list_ai_delegates_admin()')
    , ('public.get_egress_estimate_admin()')
    , ('public.get_orphans_admin()')
    , ('public.claim_orphans_admin(uuid[], text[])')
    , ('public.finish_orphans_admin(uuid[], text[])')
  -- end of section



  -- 레인 B
    ,('public.list_issues(jsonb, jsonb, integer)')
    ,('public.get_issue_stats(bigint)')
    ,('public.create_issue(jsonb)')
    ,('public.update_issue(bigint, integer, jsonb, text)')
    ,('public.move_issue(bigint, integer, text, bigint, bigint)')
    ,('public.set_issue_build(bigint, integer, bigint, bigint, text)')
    ,('public.delete_issue(bigint, integer, text)')
    ,('public.link_issue_spec(bigint, integer, bigint)')
    ,('public.unlink_issue_spec(bigint, integer, bigint)')
    ,('public.repin_issue_spec(bigint, integer, bigint)')
    ,('public.watch_issue(bigint, boolean)')
    ,('public.reassign_issues_admin(uuid, uuid, text)')
    ,('public.close_build_v2(bigint, text, text, text, bigint)')
    ,('public.acquire_edit_lease(bigint, text)')
    ,('public.renew_edit_lease(bigint, uuid)')
    ,('public.release_edit_lease(bigint, uuid)')
    ,('public.take_over_edit_lease(bigint, text, text)')
    ,('public.reorder_categories(bigint, bigint[])')
    ,('public.reorder_items(bigint, bigint, bigint[])')
    ,('public.reorder_documents(bigint, bigint[])')
  -- end of section



  -- v0.3
    ,('public.update_document_meta_v2(jsonb)')
    ,('public.update_build_v2(jsonb)')
    ,('public.create_calendar_event(jsonb)')
    ,('public.update_calendar_event(bigint, jsonb)')
    ,('public.delete_calendar_event(bigint)')
    ,('public.get_calendar(date, date)')
    ,('public.get_delete_impact(text, bigint)')
    ,('public.delete_document_v2(bigint, text)')
    ,('public.delete_item_v2(bigint, text)')
    ,('public.delete_category_v2(bigint)')
    ,('public.delete_build_v2(bigint, text)')
    ,('public.delete_issue_v2(bigint, text)')
    ,('public.save_doc_template(jsonb)')
    ,('public.delete_doc_template(bigint)')
    ,('public.reorder_doc_templates(bigint[])')
    ,('public.save_discipline_settings(jsonb)')
    ,('public.get_notifications_v2(bigint, integer)')
    ,('public.get_my_notification_prefs()')
    ,('public.save_my_notification_prefs(jsonb)')
    ,('public.mark_notification_read(bigint)')
    ,('public.mark_entity_seen(text, bigint)')
  -- end of section



  -- v0.4.0
    ,('public.request_revision_review(jsonb)')
    ,('public.decide_revision_review(bigint, text, text)')
    ,('public.cancel_revision_review(bigint)')
    ,('public.get_my_work()')
    ,('public.create_issues_from_revision(jsonb)')
    ,('public.get_ack_roster(bigint, bigint)')
    ,('public.register_issue_attachment(bigint, text, text)')
    ,('public.search_v2(text, jsonb)')
    ,('public.add_issue_dependency(bigint, bigint)')
    ,('public.remove_issue_dependency(bigint, bigint)')
  -- end of section



  -- v0.5.0 CLI
    ,('public.get_my_caps()')
    ,('public.list_ai_grants_admin()')
    ,('public.set_ai_grants_admin(jsonb)')
  -- end of section



  -- v0.5.3
    ,('public.set_doc_check(bigint, boolean)')
  -- end of section



  -- v0.5.4
    ,('public.restore_doc_checks(jsonb)')
    ,('public.set_doc_check_tree(bigint, boolean)')
  -- end of section



  -- 메신저 (docs/design/messenger-design.md 4.3, 10.3)
    ,('public.list_ai_capabilities()')
    ,('public.set_messenger_endpoint(jsonb)')
  -- end of section



  -- 복구 시험 결과 (20261214100001)
    ,('public.get_restore_drills_admin()')
  -- end of section



  -- 플레이테스트 (20261214100101)
    ,('public.create_playtest(jsonb)')
    ,('public.update_playtest(bigint, jsonb)')
    ,('public.delete_playtest(bigint, text)')
    ,('public.add_playtest_items(bigint, jsonb)')
    ,('public.remove_playtest_item(bigint)')
    ,('public.set_playtest_results(bigint, jsonb)')
    ,('public.add_playtest_feedback(jsonb)')
    ,('public.delete_playtest_feedback(bigint)')
    ,('public.promote_playtest(jsonb)')
    ,('public.register_playtest_attachment(bigint, text, text)')
  -- 문단 댓글
    ,('public.add_comment_v2(jsonb)')
  -- end of section
  ) as allowed(sig) order by sig collate "C"),
  'authenticated의 public RPC 실행 권한이 시그니처 허용 목록과 같다'
);

select is((select count(*)::int from (
  select p.proname from pg_proc p join fn on fn.oid = p.oid
  where fn.sig like 'public.%' group by p.proname having count(*) > 1
) d), 0, 'public RPC 오버로드가 없다');

select * from finish();
