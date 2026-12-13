import { useQuery, useQueryClient } from '@tanstack/react-query';
import { rpc } from './api';
import { emitAppEvent } from './events';
import { clearOfflineUser, isAccessError, isNetworkError, offlineState, setOffline } from './offline';
import type { SyncState } from './types';

export type ChangeType = 'build' | 'category' | 'item' | 'document' | 'revision' | 'attachment' | 'profile' | 'settings'
  | 'comment' | 'issue' | 'lease' | 'calendar';
const targets: Record<ChangeType, string[]> = {
  build: ['builds', 'items', 'unassigned', 'calendar', 'my-work', 'playtests', 'playtest-items', 'playtest-feedback'],
  category: ['categories', 'items'],
  item: ['items', 'unassigned', 'item-doc-history', 'my-work'],
  document: ['documents', 'items', 'unassigned', 'item-doc-history', 'calendar', 'my-work', 'search', 'doc-checks'],
  revision: ['documents', 'revisions', 'revision', 'items', 'unassigned', 'reviews', 'my-work', 'doc-issues', 'doc-checks'],
  attachment: ['attachments', 'usage'],
  profile: ['me', 'admin-users', 'admin-badges'],
  settings: ['app_meta', 'admin-badges', 'doc-templates', 'discipline-settings'],
  comment: ['comments', 'issue-comments', 'my-work', 'open-questions'],
  issue: ['issues', 'issue-stats', 'calendar', 'issue', 'issue-specs', 'issue-deps', 'my-work', 'doc-issues', 'playtest-items', 'playtest-feedback'],
  lease: ['leases'],
  calendar: ['calendar'],
};

export function changedQueryRoots(types: SyncState['changed_types']) {
  return types === 'all' ? null : new Set(types.length ? ['home', 'history', ...types.flatMap((type) => targets[type as ChangeType] ?? [])] : []);
}

export function useSyncPoll(uid: string | null, enabled: boolean) {
  const qc = useQueryClient();
  const queryKey = ['sync-state', uid];
  return useQuery({
    queryKey, enabled, networkMode: 'always', retry: false, refetchInterval: 60_000, refetchIntervalInBackground: true, refetchOnReconnect: 'always',
    queryFn: async () => {
      const previous = qc.getQueryData<SyncState>(queryKey);
      try {
        const next = await rpc<SyncState | null>('get_sync_state', { p_since: previous?.last_change_id ?? 0 });
        if (!next) {
          // 차단 및 비밀번호 교체 상태는 본인 프로필에서 확인한다.
          await qc.refetchQueries({ queryKey: ['me', uid] });
          return null;
        }
        const reconnected = offlineState() !== null;
        setOffline(null);
        const roots = changedQueryRoots(next.changed_types);
        void qc.invalidateQueries({ predicate: ({ queryKey: key }) => key[0] !== 'sync-state' &&
          (reconnected || previous != null && (roots === null || roots.has(String(key[0]))) ||
            previous?.app_meta_rev !== next.app_meta_rev && ['app_meta', 'admin-badges'].includes(String(key[0])) ||
            previous?.unread_notifications !== next.unread_notifications && key[0] === 'notifications') });
        if (previous && (next.changed_types === 'all' || next.changed_types.length)) {
          emitAppEvent({ type: 'sync:changed', types: next.changed_types });
        }
        return next;
      } catch (error) {
        if (uid && isAccessError(error)) await clearOfflineUser(uid, true);
        if (isNetworkError(error)) setOffline(offlineState() ?? Date.now());
        throw error;
      }
    },
  }).data ?? null;
}
