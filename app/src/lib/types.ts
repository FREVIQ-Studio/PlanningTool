export type Role = 'admin' | 'editor' | 'viewer' | 'ai_drafter';
export type UserStatus = 'pending' | 'active' | 'disabled';
export type Discipline = 'planning' | 'dev' | 'art3d' | 'common';
export type ProfileDiscipline = 'planning' | 'dev' | 'art3d';
export type BuildStatus = 'planned' | 'active' | 'done' | 'archived';
export type ItemStatus = 'todo' | 'in_progress' | 'done' | 'dropped' | 'carried_over';
export type ItemKind = 'feature' | 'resource';
export type PublishState = 'draft' | 'published' | 'published_with_changes';
export type DocKind = 'markdown' | 'canvas';
export type CommentTarget = 'revision' | 'item' | 'issue';
export type IssueStatus = 'todo' | 'in_progress' | 'review' | 'done' | 'canceled';
export type IssuePriority = 'p0' | 'p1' | 'p2' | 'p3';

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
  features?: Record<string, boolean>;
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
  created_by?: string;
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
  document_kind?: DocKind | null;
  ai_delegator?: string | null;
  is_ai_author?: boolean;
}

export interface DocumentRow {
  kind?: DocKind;
  ai_delegator?: string | null;
  is_ai_author?: boolean;
  latest_published_title?: string | null;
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
  ai_delegator?: string | null;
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
  by_ai?: boolean;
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
  kind: 'build' | 'item' | 'document' | 'issue';
  id: number;
  title: string;
  subtitle: string;
  snippet: string | null;
  is_draft: boolean;
  deleted: boolean;
}

export interface CommentAnchor { x: number; y: number; element_id?: string }
export interface CommentRow { id: number; target_type: CommentTarget; target_id: number; parent_id: number | null;
  kind: 'comment' | 'question'; body: string; anchor: CommentAnchor | null; resolved_at: string | null;
  resolved_by: string | null; created_at: string; created_by: string; author_name: string;
  edited_at: string | null; deleted_at: string | null }
export interface IssueRow { id: number; title: string; description: string; type: 'task' | 'bug' | 'request';
  status: IssueStatus; priority: IssuePriority; assignee_id: string | null; reporter_id: string;
  discipline: string | null; build_id: number | null; item_id: number | null; due_date: string | null;
  labels: string[]; sort_key: string; version: number; closed_at: string | null;
  external_url: string | null; external_key: string | null; created_at: string; updated_at: string }
export interface NotificationRow { id: number; at: string; action: string; entity_type: string; entity_id: number;
  summary: string; actor_name: string | null; by_ai: boolean; seen: boolean }
export interface SyncState { last_change_id: number; changed_types: string[] | 'all'; unread_notifications: number;
  app_meta_rev: number; usage_level: 'ok' | 'notice' | 'limit' | 'danger' }
export interface DocSlotProps { doc: DocumentRow; revision: Revision; tab: 'published' | 'draft' }
export interface DiffSlotProps { doc: DocumentRow; from: Revision; to: Revision }
export interface CreateDocOption { id: string; label: string; kind: DocKind; initialTitle?: string; initialContent: () => string }
export interface DashboardCardSpec { id: string; area: 'hero' | 'side-top' | 'side-bottom' | 'list' | 'chart-wide' | 'chart-narrow' | 'extra';
  roles?: Role[]; order: number; Component: React.ComponentType<{ buildId: number | null }> }

// 레인 A

// 레인 B
export interface IssueDetailRow extends IssueRow {
  assignee_name: string | null;
  assignee_status: UserStatus | null;
  reporter_name: string | null;
  build_name: string | null;
  build_status: BuildStatus | null;
  item_title: string | null;
  item_document_id: number | null;
  item_pinned_revision_id: number | null;
  item_pinned_version_no: number | null;
  watcher_count: number;
  is_watching: boolean;
  spec_link_count: number;
  open_blocker_count?: number; // v0.4.0: 끝나지 않은 선행 이슈 수(이전 DB에는 없음)
}

export interface IssueSpecLinkRow {
  issue_id: number;
  document_id: number;
  revision_id: number;
  created_at: string;
  created_by: string;
  document_title: string;
  document_kind: DocKind;
  document_deleted_at: string | null;
  linked_version_no: number | null;
  linked_rev_no: number;
  linked_title: string;
  latest_published_rev_id: number | null;
  latest_version_no: number | null;
  is_outdated: boolean;
}

export interface IssueStats {
  total: number;
  by_status: Record<IssueStatus, number>;
  overdue: number;
  my_open: number;
  my_overdue: number;
  unassigned_open: number;
  disabled_assignee_open: number;
  completion_pct: number;
}

export interface EditLeaseRow {
  document_id: number;
  generation: number;
  user_id: string;
  client_label: string;
  acquired_at: string;
  renewed_at: string;
  expires_at: string;
  is_active: boolean;
  holder_name: string | null;
}

export interface MemberOption {
  id: string;
  display_name: string;
  role: Role;
  discipline: ProfileDiscipline | null;
  status: UserStatus;
  is_ai: boolean;
}

// v0.3 (편집기·캘린더·담당·삭제·업데이트)
export interface DocumentRow {
  assignee_id?: string | null;
  assignee_name?: string | null;
  due_date?: string | null;
}
export interface Build {
  start_date?: string | null;
}
export type CalendarKind = 'event' | 'doc_due' | 'build' | 'issue_due';
export type CalendarColor = 'teal' | 'blue' | 'violet' | 'amber' | 'rose' | 'gray';
export interface CalendarEntry {
  kind: CalendarKind;
  id: number;
  title: string;
  start: string;
  end: string | null;
  color?: CalendarColor;
  description?: string;
  build_id?: number | null;
  created_by?: string;
  created_by_name?: string | null;
  assignee_id?: string | null;
  assignee_name?: string | null;
  status?: string;
  has_start?: boolean;
  // v0.4.0 get_calendar 추가 필드
  discipline?: string | null;
  build_ids?: number[] | null;
  blocked?: boolean;
}
export type DeleteTarget = 'document' | 'item' | 'build' | 'category' | 'issue';
export type DeleteImpact = Record<string, number | string | string[] | null>;
// v0.3 템플릿·직군 표시 (관리자 설정)
export interface DocTemplate {
  id: number;
  name: string;
  icon: string;
  description: string;
  kind: DocKind;
  body: string;
  default_discipline: Discipline | null;
  sort_order: number;
  hidden: boolean;
  builtin_key: string | null;
}
export interface DisciplineSetting { code: Discipline | ProfileDiscipline; label: string; sort_order: number; hidden: boolean }
