-- RLS와 권한 최종 정리 (DESIGN.md 3.3, 3.4, 7.2)
-- 이 파일은 "허용 목록"이다. 새 테이블·함수를 추가하는 마이그레이션은 같은 방식으로 권한을 명시해야 하고,
-- supabase/tests/01_permissions.test.sql 이 허용 목록과 실제 권한이 같은지 검사한다.

-- ── RLS 켜기 ─────────────────────────────────────────────────
alter table public.profiles enable row level security;
alter table public.app_meta enable row level security;
alter table public.app_settings enable row level security;
alter table public.builds enable row level security;
alter table public.categories enable row level security;
alter table public.documents enable row level security;
alter table public.doc_revisions enable row level security;
alter table public.attachments enable row level security;
alter table public.revision_attachments enable row level security;
alter table public.build_items enable row level security;
alter table public.change_log enable row level security;

-- ── 전부 회수 ────────────────────────────────────────────────
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema app from public, anon, authenticated;
revoke all on schema app from public, anon;
grant usage on schema app to authenticated;

-- ── 읽기 정책: 활성 멤버만 ──────────────────────────────────────
create policy members_read on public.app_meta for select to authenticated using ((select app.is_member()));
create policy members_read on public.builds for select to authenticated using ((select app.is_member()));
create policy members_read on public.categories for select to authenticated using ((select app.is_member()));
create policy members_read on public.documents for select to authenticated using ((select app.is_member()));
create policy members_read on public.doc_revisions for select to authenticated using ((select app.is_member()));
create policy members_read on public.attachments for select to authenticated using ((select app.is_member()));
create policy members_read on public.revision_attachments for select to authenticated using ((select app.is_member()));
create policy members_read on public.build_items for select to authenticated using ((select app.is_member()));
create policy members_read on public.change_log for select to authenticated using ((select app.is_member()));
-- app_settings: 정책 없음 (관리자 RPC로만)

-- profiles: 본인 행 + 멤버에게 활성·비활성 행 (승인 대기 행은 관리자 RPC로만)
create policy profiles_self on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy profiles_members on public.profiles for select to authenticated
  using ((select app.is_member()) and status in ('active', 'disabled'));

-- ── 읽기 권한 부여 ────────────────────────────────────────────
grant select on public.app_meta, public.builds, public.categories, public.documents, public.doc_revisions,
  public.attachments, public.revision_attachments, public.build_items, public.change_log to authenticated;
grant select (id, display_name, role, discipline, status) on public.profiles to authenticated;
grant select on public.v_documents, public.v_build_items, public.v_unassigned_items, public.v_unlinked_documents,
  public.v_change_log, public.v_revisions to authenticated;

-- ── 함수 실행 권한 ────────────────────────────────────────────
grant execute on function app.my_role(), app.is_member(), app.valid_attachment_path(text) to authenticated;
-- app.like_pattern은 INVOKER 읽기 RPC(search)가 부른다
grant execute on function app.like_pattern(text) to authenticated;

grant execute on function public.ping() to anon, authenticated;

grant execute on function
  public.get_my_profile(),
  public.update_my_profile(text),
  public.clear_must_change_password(),
  public.list_users_admin(),
  public.approve_user(uuid, text, text),
  public.set_user_role(uuid, text, text),
  public.set_user_status(uuid, text, text),
  public.set_signup_code(text),
  public.get_admin_badges(),
  public.get_usage_admin(),
  public.update_app_meta(text, text, text, text),
  public.record_backup(),
  public.get_home(),
  public.search(text),
  public.create_document(bigint, text, text, text),
  public.save_document(bigint, int, text, text, text),
  public.publish_document(bigint, int, text),
  public.update_document_meta(bigint, bigint, text),
  public.move_document(bigint, text),
  public.delete_document(bigint, text),
  public.restore_document(bigint, text),
  public.register_attachment(bigint, text, text),
  public.create_build(text, text, text, date, bigint),
  public.update_build(bigint, text, text, date),
  public.rename_build(bigint, text, text),
  public.set_build_status(bigint, text, text),
  public.delete_build(bigint),
  public.create_category(bigint, text),
  public.rename_category(bigint, text),
  public.delete_category(bigint),
  public.move_category(bigint, text),
  public.create_item(bigint, bigint, text, text, text, text, bigint),
  public.update_item(bigint, text, text, text, text, text, text),
  public.move_item(bigint, text, bigint),
  public.assign_item_to_build(bigint, bigint, bigint, text),
  public.unassign_item_from_build(bigint, text),
  public.delete_item(bigint, text),
  public.assign_document(bigint, bigint, bigint),
  public.repin_item(bigint, bigint, bigint, text),
  public.unassign_document(bigint, text),
  public.carry_over_items(bigint, bigint, bigint[], boolean, text)
to authenticated;

-- Edge Function(admin-reset-password) 전용
revoke execute on function public.admin_mark_password_reset(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_mark_password_reset(uuid, uuid) to service_role;

-- 첫 관리자 지정은 postgres(SQL 편집기)만
revoke execute on function app.bootstrap_admin(text) from public, anon, authenticated, service_role;
