import { useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { rpc } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { markNotificationRead } from '../../lib/notificationReads';
import type { Notification } from '../../lib/queries/laneA';
import type { DocumentRow } from '../../lib/types';
import { dismissInboxNotification, isDueAlarmExpired, useDismissedInboxIds } from '../../notify/dueAlarm';
import { todayIso } from '../../v3/MyTasks';
import { ErrorBox, Loading, useRun } from '../ui';
import { Badge, Button, Card, EmptyState, IconButton } from '../ui/index';

export function NotificationFeed({ compact = false, onNavigate }: { compact?: boolean; onNavigate?: () => void }) {
  const { profile, offline, canParticipate } = useAuth();
  const client = useQueryClient();
  const run = useRun();
  const [marking, setMarking] = useState(false);
  const dismissedIds = useDismissedInboxIds(profile?.id);
  const pageSize = compact ? 8 : 25;
  const inbox = useInfiniteQuery({
    queryKey: ['notifications', profile?.id, pageSize], initialPageParam: null as number | null, enabled: !offline,
    queryFn: ({ pageParam }) => rpc<Notification[]>('get_notifications', { p_before: pageParam, p_limit: pageSize }),
    getNextPageParam: (last) => last.length === pageSize ? last.at(-1)?.id : undefined,
  });
  const allRows = inbox.data?.pages.flat() ?? [];
  const cachedDocs = client.getQueryData<DocumentRow[]>(['documents']);
  const today = todayIso();
  const rows = allRows.filter((row) => {
    if (dismissedIds.has(row.id)) return false;
    if (row.action === 'set_doc_plan' && row.entity_type === 'document' && cachedDocs) {
      const doc = cachedDocs.find((d) => d.id === row.entity_id);
      if (doc?.due_date && isDueAlarmExpired(doc.due_date, today)) return false;
    }
    return true;
  });
  const mark = async () => {
    if (!rows[0] || marking) return;
    setMarking(true);
    try {
      await run(() => rpc('mark_notifications_seen', { p_last_id: rows[0].id }));
      await Promise.all([
        client.invalidateQueries({ queryKey: ['notifications'] }),
        client.invalidateQueries({ queryKey: ['sync-state', profile?.id] }),
      ]);
    } finally { setMarking(false); }
  };
  const dismiss = (row: Notification) => {
    dismissInboxNotification(profile?.id, row.id);
    if (!row.seen && canParticipate) void markNotificationRead(client, profile?.id, row.id).catch(() => {});
  };

  return <Card className={compact ? 'a-notifications a-notifications-compact' : 'a-notifications'}>
    <header className="row gap wrap">
      <h2>알림</h2>
      {canParticipate && rows.some((row) => !row.seen) &&
        <Button disabled={marking} onClick={() => void mark()}>모두 읽음</Button>}
    </header>
    {offline ? <EmptyState>연결되면 알림을 볼 수 있습니다.</EmptyState> : <>
      {inbox.isPending && <Loading />}
      {inbox.error && <ErrorBox error={inbox.error} />}
      {inbox.isSuccess && !rows.length && <EmptyState>새로 표시할 알림이 없습니다.</EmptyState>}
      <ol className="a-notification-list">
        {rows.map((row) => <li key={row.id} data-unread={!row.seen}>
          <Link to={row.path} onClick={() => {
            // 알림을 열면 그 알림만 읽음 처리한다(v0.3.4). 실패해도 이동은 막지 않는다.
            if (!row.seen && canParticipate) void markNotificationRead(client, profile?.id, row.id).catch(() => {});
            onNavigate?.();
          }}>
            <strong>{row.summary}</strong> {row.by_ai && <Badge tone="info">AI</Badge>}
            {!row.seen && <Badge tone="info">안 읽음</Badge>}
            <small>{fmtDateTime(row.at)}{row.actor_name && ` · ${row.actor_name}`}</small>
          </Link>
          <IconButton label={`${row.summary} 알림 지우기`} onClick={() => dismiss(row)}><X size={14} /></IconButton>
        </li>)}
      </ol>
      {compact ? <Link to="/notifications" onClick={onNavigate}>전체 알림 보기</Link> :
        inbox.hasNextPage && <Button disabled={inbox.isFetchingNextPage} onClick={() => void inbox.fetchNextPage()}>더 보기</Button>}
    </>}
  </Card>;
}

export function NotificationsPage() {
  return <div className="page"><h1>알림함</h1><NotificationFeed /></div>;
}
