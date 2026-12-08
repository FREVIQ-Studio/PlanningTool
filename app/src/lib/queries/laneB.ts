// 레인 B의 이슈·캔버스 조회.
import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { rpc, select } from '../api';
import { emitAppEvent } from '../events';
import type { CommentRow, EditLeaseRow, IssueDetailRow, IssueSpecLinkRow, IssueStats, IssueStatus, MemberOption } from '../types';

export interface IssueFilter {
  build_id?: number | 'backlog' | null;
  status?: IssueStatus | IssueStatus[];
  assignee_id?: string | 'unassigned' | 'me';
  reporter_id?: string;
  priority?: string;
  type?: string;
  discipline?: string;
  item_id?: number;
  label?: string;
  q?: string;
  recent_closed_only?: boolean;
}

export function useIssues(filter: IssueFilter = {}, limit = 100) {
  return useQuery({
    queryKey: ['issues', filter, limit],
    queryFn: () => rpc<IssueDetailRow[]>('list_issues', { p_filter: filter, p_cursor: null, p_limit: limit }),
  });
}

export function useIssue(issueId: number | null | undefined) {
  return useQuery({
    queryKey: ['issue', issueId],
    enabled: !!issueId,
    queryFn: () => select<IssueDetailRow | null>((s) => s.from('v_issues').select('*').eq('id', issueId!).maybeSingle()),
  });
}

export function useIssueSpecLinks(issueId: number | null | undefined) {
  return useQuery({
    queryKey: ['issue-specs', issueId],
    enabled: !!issueId,
    queryFn: () => select<IssueSpecLinkRow[]>((s) =>
      s.from('v_issue_spec_links').select('*').eq('issue_id', issueId!).order('created_at')),
  });
}

export function useIssueComments(issueId: number | null | undefined) {
  return useQuery({
    queryKey: ['issue-comments', issueId],
    enabled: !!issueId,
    queryFn: () => select<(CommentRow & { profiles?: { display_name: string } | null })[]>((s) =>
      s.from('comments')
        .select('id, target_type, target_id, parent_id, kind, body, anchor, resolved_at, resolved_by, created_at, created_by, edited_at, deleted_at, profiles:created_by(display_name)')
        .eq('target_type', 'issue')
        .eq('target_id', issueId!)
        .is('deleted_at', null)
        .order('id')),
  });
}

export function useIssueStats(buildId: number | null = null) {
  return useQuery({
    queryKey: ['issue-stats', buildId],
    queryFn: () => rpc<IssueStats>('get_issue_stats', { p_build_id: buildId }),
  });
}

export function useMembers() {
  return useQuery({
    queryKey: ['members-list'],
    queryFn: () => select<MemberOption[]>((s) =>
      s.from('profiles').select('id, display_name, role, discipline, status, is_ai').order('display_name')),
    staleTime: 60_000,
  });
}

export function useEditLease(docId: number | null | undefined) {
  return useQuery({
    queryKey: ['edit-lease', docId],
    enabled: !!docId,
    queryFn: () => select<EditLeaseRow | null>((s) =>
      s.from('v_edit_leases').select('*').eq('document_id', docId!).maybeSingle()),
    refetchInterval: 30_000,
  });
}

export function useInvalidateLaneB() {
  const qc = useQueryClient();
  return useCallback((issueId?: number) => {
    void qc.invalidateQueries({ queryKey: ['issues'] });
    void qc.invalidateQueries({ queryKey: ['issue-stats'] });
    if (issueId) {
      void qc.invalidateQueries({ queryKey: ['issue', issueId] });
      void qc.invalidateQueries({ queryKey: ['issue-specs', issueId] });
      void qc.invalidateQueries({ queryKey: ['issue-comments', issueId] });
      emitAppEvent({ type: 'issue:changed', issueId });
    }
  }, [qc]);
}

export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = {
  todo: '할 일',
  in_progress: '진행 중',
  review: '리뷰',
  done: '완료',
  canceled: '취소',
};

export const ISSUE_STATUS_ORDER: IssueStatus[] = ['todo', 'in_progress', 'review', 'done', 'canceled'];

export const ISSUE_PRIORITY_LABEL: Record<string, string> = {
  p0: 'P0 긴급',
  p1: 'P1 높음',
  p2: 'P2 보통',
  p3: 'P3 낮음',
};

export const ISSUE_TYPE_LABEL: Record<string, string> = {
  task: '작업',
  bug: '버그',
  request: '요청',
};
