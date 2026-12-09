// v0.4.0 조회: 리비전 검토, 기획서에 연결된 이슈, 열람 명단, 미해결 질문, 이슈 선후행, 검색
import { useQuery } from '@tanstack/react-query';
import { rpc, select } from '../api';
import type { Discipline, IssueDetailRow, IssueStatus } from '../types';

export type ReviewState = 'pending' | 'approved' | 'changes_requested' | 'canceled';
export interface RevisionReview {
  id: number; revision_id: number; document_id: number; reviewer_id: string; discipline: Discipline | null; state: ReviewState;
  request_note: string | null; decision_note: string | null; due_date: string | null; requested_by: string;
  requested_at: string; decided_at: string | null; reviewer_name: string | null; requested_by_name: string | null;
  rev_no: number; version_no: number | null; document_title: string; is_head: boolean;
}
export const REVIEW_STATE_LABEL: Record<ReviewState, string> = {
  pending: '검토 대기', approved: '승인', changes_requested: '수정 요청', canceled: '취소',
};

// 이전 서버(표 없음)는 빈 목록으로 본다
function missingRelation(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return code === '42P01' || code === 'PGRST205' || code === 'PGRST202' || code === '42883';
}
async function orEmpty<T>(fn: () => Promise<T[]>): Promise<T[]> {
  try { return await fn(); } catch (e) { if (missingRelation(e)) return []; throw e; }
}

export function fetchRevisionReviews(docId: number) {
  return orEmpty(() => select<RevisionReview[]>((s) => s.from('v_revision_reviews').select('*')
    .eq('document_id', docId).order('requested_at', { ascending: false }).order('id')));
}
export function useRevisionReviews(docId: number | null | undefined, enabled = true) {
  return useQuery({ queryKey: ['reviews', docId], enabled: enabled && !!docId, queryFn: () => fetchRevisionReviews(docId!) });
}

// 기획서의 리비전에 달린 미해결 질문(최상위 질문만)
export interface OpenQuestion { id: number; target_id: number; body: string; created_at: string }
export async function fetchOpenQuestions(docId: number): Promise<OpenQuestion[]> {
  const revs = await select<{ id: number }[]>((s) => s.from('doc_revisions').select('id').eq('document_id', docId));
  if (!revs.length) return [];
  return select<OpenQuestion[]>((s) => s.from('comments').select('id,target_id,body,created_at').eq('target_type', 'revision')
    .in('target_id', revs.map((r) => r.id)).eq('kind', 'question').is('parent_id', null).is('resolved_at', null).is('deleted_at', null)
    .order('id'));
}
export function useOpenQuestions(docId: number | null | undefined, enabled = true) {
  return useQuery({ queryKey: ['open-questions', docId], enabled: enabled && !!docId, queryFn: () => fetchOpenQuestions(docId!) });
}

// 확정 전 확인: 미해결 질문, 이 리비전의 검토 상태
export interface PublishChecks { openQuestions: number; pending: string[]; changesRequested: string[]; approved: string[] }
export function summarizeChecks(questions: OpenQuestion[], reviews: RevisionReview[], revisionId: number | null): PublishChecks {
  const mine = reviews.filter((r) => r.revision_id === revisionId && r.state !== 'canceled');
  const names = (state: ReviewState) => mine.filter((r) => r.state === state).map((r) => r.reviewer_name ?? '팀원');
  return { openQuestions: questions.length, pending: names('pending'), changesRequested: names('changes_requested'), approved: names('approved') };
}

// 기획서에 연결된 이슈 (이슈 → 확정 기획서 연결)
export interface DocIssueRow extends Pick<IssueDetailRow, 'id' | 'title' | 'status' | 'priority' | 'discipline' | 'assignee_name' | 'build_name' | 'due_date' | 'type'> {
  linked_version_no: number | null; revision_id: number;
}
export function useDocIssues(docId: number | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ['doc-issues', docId],
    enabled: enabled && !!docId,
    queryFn: async () => {
      const links = await select<{ issue_id: number; revision_id: number; linked_version_no: number | null }[]>((s) =>
        s.from('v_issue_spec_links').select('issue_id,revision_id,linked_version_no').eq('document_id', docId!));
      if (!links.length) return [] as DocIssueRow[];
      const issues = await select<IssueDetailRow[]>((s) => s.from('v_issues')
        .select('id,title,status,priority,discipline,assignee_name,build_name,due_date,type')
        .in('id', links.map((l) => l.issue_id)).is('deleted_at', null).order('id'));
      const byId = new Map(links.map((l) => [l.issue_id, l]));
      return issues.map((i): DocIssueRow => ({ ...i, linked_version_no: byId.get(i.id)?.linked_version_no ?? null, revision_id: byId.get(i.id)!.revision_id }));
    },
  });
}

export interface AckRosterRow { user_id: string; display_name: string; discipline: string | null; acked_at: string | null }
export function useAckRoster(itemId: number | null, revisionId: number, enabled = true) {
  return useQuery({
    queryKey: ['a-ack', 'roster', itemId, revisionId],
    enabled: enabled && revisionId > 0,
    queryFn: async () => {
      try { return await rpc<AckRosterRow[] | null>('get_ack_roster', { p_item_id: itemId, p_revision_id: revisionId }); }
      catch (e) { if (missingRelation(e)) return null; throw e; }
    },
  });
}

// 이슈 선후행
export interface IssueDependencyRow {
  blocker_id: number; blocked_id: number; blocker_title: string; blocker_status: IssueStatus; blocker_due_date: string | null; blocker_deleted: boolean;
  blocked_title: string; blocked_status: IssueStatus; blocked_due_date: string | null; blocked_deleted: boolean;
}
export function useIssueDependencies(issueId: number | null | undefined) {
  return useQuery({
    queryKey: ['issue-deps', issueId],
    enabled: !!issueId,
    queryFn: () => orEmpty(() => select<IssueDependencyRow[]>((s) => s.from('v_issue_dependencies').select('*')
      .or(`blocker_id.eq.${issueId},blocked_id.eq.${issueId}`))),
  });
}
export function useAllIssueDependencies(enabled = true) {
  return useQuery({
    queryKey: ['issue-deps', 'all'],
    enabled,
    queryFn: () => orEmpty(() => select<IssueDependencyRow[]>((s) => s.from('v_issue_dependencies').select('*').limit(2000))),
  });
}
