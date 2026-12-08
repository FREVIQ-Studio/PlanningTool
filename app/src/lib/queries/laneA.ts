import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthProvider';
import { rpc, select } from '../api';
import { onAppEvent } from '../events';
import type { CommentRow, CommentTarget, NotificationRow, Role } from '../types';

export type Notification = NotificationRow & { path: string };
export interface Backlink { id: number; title: string; rev_no: number; version_no: number | null; target_versions: (number | null)[] }
export interface AckState { mine: boolean; confirmed: number; total: number | null }
export interface LaneACounts { ack_pending: number; questions: number; ai_drafts: number }
export interface SeriesPoint { day: string; items: number; issues: number }
export interface Member { id: string; display_name: string; role: Role }

// The common poll invalidates its own fixed roots. Refresh lane-owned data through its event slot.
export function useLaneSync(root: string, types: readonly string[]) {
  const client = useQueryClient();
  useEffect(() => onAppEvent('sync:changed', (event) => {
    const changed = event.types;
    if (changed === 'all' || types.some((type) => changed.includes(type))) {
      void client.invalidateQueries({ queryKey: [root] });
    }
  }), [client, root, types]);
}

const revisionChanges = ['revision', 'document'] as const;
const receiptChanges = ['item', 'revision', 'document', 'profile'] as const;
const dashboardChanges = ['build', 'item', 'revision', 'document', 'profile', 'comment', 'issue'] as const;

export function useMembers(enabled = true) {
  const { offline } = useAuth();
  useLaneSync('a-members', receiptChanges);
  return useQuery({
    queryKey: ['a-members'], enabled: enabled && !offline,
    queryFn: () => select<Member[]>((s) => s.from('profiles').select('id,display_name,role')
      .eq('status', 'active').neq('role', 'ai_drafter').order('display_name').order('id')),
  });
}

export function useMemberName(id: string | null | undefined) {
  const { offline } = useAuth();
  return useQuery({
    queryKey: ['a-members', id], enabled: Boolean(id) && !offline,
    queryFn: () => select<{ display_name: string } | null>((s) =>
      s.from('profiles').select('display_name').eq('id', id!).maybeSingle()),
  });
}

export function useComments(target: CommentTarget, id: number) {
  const { offline } = useAuth();
  return useQuery({
    queryKey: ['comments', target, id], enabled: !offline && Number.isSafeInteger(id) && id > 0,
    queryFn: async () => {
      const rows = await select<(Omit<CommentRow, 'author_name'> & { author: { display_name: string } | null })[]>((s) =>
        s.from('comments').select('*,author:profiles!comments_created_by_fkey(display_name)').eq('target_type', target)
          .eq('target_id', id).order('id'));
      return rows.map(({ author, ...comment }) => ({ ...comment, author_name: author?.display_name ?? '팀원' }));
    },
  });
}

export function useBacklinks(id: number) {
  const { offline } = useAuth();
  useLaneSync('a-backlinks', revisionChanges);
  return useQuery({
    queryKey: ['a-backlinks', id], enabled: !offline,
    queryFn: () => rpc<Backlink[]>('get_doc_backlinks', { p_document_id: id }),
  });
}

export function useAcknowledgment(itemId: number | null, revisionId: number) {
  const { offline } = useAuth();
  useLaneSync('a-ack', receiptChanges);
  return useQuery({
    queryKey: ['a-ack', itemId, revisionId], enabled: !offline && revisionId > 0,
    queryFn: () => rpc<AckState | null>('get_ack_state', { p_item_id: itemId, p_revision_id: revisionId }),
  });
}

export function useLaneACounts(buildId: number | null) {
  const { offline } = useAuth();
  useLaneSync('a-counts', dashboardChanges);
  return useQuery({ queryKey: ['a-counts', buildId], enabled: !offline,
    queryFn: () => rpc<LaneACounts>('get_lane_a_counts', { p_build_id: buildId }) });
}

export function useDashboardSeries(buildId: number | null) {
  const { offline } = useAuth();
  useLaneSync('a-series', dashboardChanges);
  return useQuery({ queryKey: ['a-series', buildId], enabled: !offline && buildId !== null,
    queryFn: () => rpc<{ points: SeriesPoint[] }>('get_dashboard_series', { p_build_id: buildId }) });
}
