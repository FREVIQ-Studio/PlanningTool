// v0.3.4 알림 읽음 처리와 즉시 반영.
// - 알림 하나를 열면(목록 클릭·Windows 알림 클릭) mark_notification_read로 그 알림만 읽음 처리한다.
// - 화면은 서버 응답을 기다리지 않고 바로 바꾸고(낙관적 갱신), 끝나면 서버 값으로 다시 읽는다.
// - 새 알림은 Realtime(change_log INSERT)을 받으면 곧바로 동기화 상태를 다시 읽어 배지를 갱신한다(60초 폴링은 예비).
import { useEffect } from 'react';
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { rpc } from './api';
import { isTauri } from './native';
import { supabase } from './supabase';
import type { NotificationRow, SyncState } from './types';

type Page = (NotificationRow & { path: string })[];

// 캐시에 있는 알림 목록과 안 읽은 개수를 바로 고친다. 실제로 안 읽음 → 읽음으로 바뀐 경우에만 개수를 줄인다.
export function applyNotificationRead(qc: QueryClient, uid: string | undefined, id: number): boolean {
  let changed = false;
  qc.setQueriesData<InfiniteData<Page>>({ queryKey: ['notifications'] }, (data) => {
    if (!data?.pages) return data;
    return { ...data, pages: data.pages.map((page) => page.map((row) => {
      if (row.id !== id || row.seen) return row;
      changed = true;
      return { ...row, seen: true };
    })) };
  });
  if (changed) {
    qc.setQueryData<SyncState | null>(['sync-state', uid], (s) => s ? { ...s, unread_notifications: Math.max(0, s.unread_notifications - 1) } : s);
  }
  return changed;
}

export async function markNotificationRead(qc: QueryClient, uid: string | undefined, id: number): Promise<void> {
  applyNotificationRead(qc, uid, id);
  try {
    await rpc('mark_notification_read', { p_id: id });
  } finally {
    // 다른 PC에서 읽었거나 실패했을 수 있으니 서버 값으로 맞춘다
    void qc.invalidateQueries({ queryKey: ['notifications'] });
    void qc.invalidateQueries({ queryKey: ['sync-state', uid] });
  }
}

// 트레이 툴팁·작업 표시줄 겹침 아이콘에 안 읽은 개수를 보인다(설치 앱만)
export async function showUnreadBadge(count: number): Promise<void> {
  if (!isTauri) return;
  await invoke('set_unread_badge', { count: Math.max(0, Math.min(count, 9999)) }).catch(() => {});
}

export function useUnreadBadge(count: number | undefined) {
  useEffect(() => { if (count !== undefined) void showUnreadBadge(count); }, [count]);
}

export const REALTIME_DEBOUNCE_MS = 400;

// change_log에 새 행이 생기면 동기화 상태를 다시 읽는다(짧게 모아서 한 번).
export function useRealtimeSync(uid: string | null, enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!uid || !enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refetch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void qc.refetchQueries({ queryKey: ['sync-state', uid] }), REALTIME_DEBOUNCE_MS);
    };
    const channel = supabase.channel(`change-log:${uid}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'change_log' }, refetch)
      .subscribe((status) => {
        // 다시 연결되면 그사이 놓친 변경을 한 번 따라잡는다
        if (status === 'SUBSCRIBED') refetch();
      });
    return () => { clearTimeout(timer); void supabase.removeChannel(channel); };
  }, [uid, enabled, qc]);
}
