// 복구 시 외래 키 의존순. 레인은 자기 구역만 편집한다.
export const BACKUP_TABLES = [
  // 0단계
  'public.profiles', 'public.app_meta', 'public.app_settings', 'public.builds', 'public.categories',
  'public.documents', 'public.doc_revisions', 'public.attachments', 'public.revision_attachments',
  'public.build_items', 'public.change_log', 'public.comments', 'public.notification_state',
  'public.edit_leases', 'app.password_resets',
  // end of section



  // 레인 A
  'public.doc_links', 'public.acks',
  // end of section



  // 레인 B
  'public.issues', 'public.issue_spec_links', 'public.issue_watchers',
  // end of section



  // v0.3
  'public.calendar_events',
  'public.doc_templates',
  'public.discipline_settings',
  'public.notification_reads',
  'public.entity_views',
  // end of section



  // v0.4.0
  'public.revision_reviews',
  'public.issue_dependencies',
  // end of section



  // v0.5.0 CLI (app.request_receipts·app.ai_write_ticks는 일시 데이터라 백업하지 않는다)
  'public.ai_grants',
  // end of section



  // v0.5.3
  'public.doc_checks',
  // end of section



  // 플레이테스트
  'public.playtests', 'public.playtest_items', 'public.playtest_feedback',
  // end of section
];
export const PUBLIC_TABLES = BACKUP_TABLES.filter((table) => table.startsWith('public.')).map((table) => table.slice(7));
