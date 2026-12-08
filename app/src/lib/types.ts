export type Role = 'admin' | 'editor' | 'viewer';
export type UserStatus = 'pending' | 'active' | 'disabled';
export type Discipline = 'dev' | 'art3d' | 'common';
export type ProfileDiscipline = 'planning' | 'dev' | 'art3d';
export type BuildStatus = 'planned' | 'active' | 'done' | 'archived';
export type ItemStatus = 'todo' | 'in_progress' | 'done' | 'dropped' | 'carried_over';
export type ItemKind = 'feature' | 'resource';
export type PublishState = 'draft' | 'published' | 'published_with_changes';

export interface MyProfile {
  id: string;
  display_name: string;
  role: Role;
  discipline: ProfileDiscipline | null;
  status: UserStatus;
  must_change_password: boolean;
}

export interface AppMeta {
  workspace_name: string;
  min_app_version: string;
  latest_app_version: string;
  download_note: string;
  last_backup_at: string | null;
}

export interface Build {
  id: number;
  name: string;
  title: string;
  description: string;
  status: BuildStatus;
  target_date: string | null;
  first_done_at: string | null;
  closed_at: string | null;
  created_at: string;
  ver_major: number;
  ver_minor: number;
  ver_patch: number;
  ver_suffix: string | null;
}

export interface Category {
  id: number;
  build_id: number;
  name: string;
  sort_order: number;
}

export interface BuildItem {
  id: number;
  build_id: number | null;
  category_id: number | null;
  title: string;
  discipline: Discipline;
  kind: ItemKind;
  status: ItemStatus;
  scope_note: string;
  document_id: number | null;
  pinned_revision_id: number | null;
  carried_from_item_id: number | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  build_name: string | null;
  build_status: BuildStatus | null;
  category_name: string | null;
  category_sort_order: number | null;
  document_title: string | null;
  document_deleted_at: string | null;
  pinned_title: string | null;
  pinned_version_no: number | null;
  pinned_rev_no: number | null;
  latest_published_rev_id: number | null;
  latest_version_no: number | null;
  is_outdated: boolean;
  carried_to_item_id: number | null;
  updated_by_name: string | null;
  unassigned_reason?: 'no_build' | 'no_document' | 'no_pin';
}

export interface DocumentRow {
  id: number;
  parent_id: number | null;
  sort_order: number;
  discipline: Discipline;
  title: string;
  head_rev_no: number;
  head_rev_id: number;
  latest_published_rev_id: number | null;
  deleted_at: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  latest_version_no: number | null;
  latest_published_rev_no: number | null;
  latest_published_at: string | null;
  publish_state: PublishState;
  created_by_name: string | null;
  updated_by_name: string | null;
}

export interface Revision {
  id: number;
  document_id: number;
  rev_no: number;
  title: string;
  content: string;
  change_note: string | null;
  created_at: string;
  created_by: string;
  version_no: number | null;
  published_at: string | null;
  publish_note: string | null;
}

export interface RevisionListRow {
  id: number;
  document_id: number;
  rev_no: number;
  title: string;
  change_note: string | null;
  created_at: string;
  version_no: number | null;
  published_at: string | null;
  publish_note: string | null;
  bytes: number;
  created_by_name: string | null;
  published_by_name: string | null;
}

export interface ChangeLogRow {
  id: number;
  at: string;
  actor_id: string | null;
  actor_name: string | null;
  entity_type: string;
  entity_id: string;
  build_id: number | null;
  document_id: number | null;
  action: string;
  summary: string;
  reason: string | null;
  data?: Record<string, unknown> | null;
}

export interface HomeData {
  current_build: null | {
    id: number;
    name: string;
    title: string;
    target_date: string | null;
    counts: Partial<Record<ItemStatus, number>> | null;
    open_by_discipline: Partial<Record<Discipline, number>> | null;
    outdated: number;
  };
  next_build: null | { id: number; name: string; title: string; target_date: string | null; items: number };
  recent_changes: ChangeLogRow[];
  unassigned_count: number;
}

export interface AdminUser {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  discipline: ProfileDiscipline | null;
  status: UserStatus;
  must_change_password: boolean;
  created_at: string;
  approved_at: string | null;
}

export interface SearchRow {
  kind: 'build' | 'item' | 'document';
  id: number;
  title: string;
  subtitle: string;
  snippet: string | null;
  is_draft: boolean;
  deleted: boolean;
}
