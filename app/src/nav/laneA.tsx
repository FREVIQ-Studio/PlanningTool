import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { NotificationFeed } from '../components/laneA/Notifications';
import { Badge, IconButton } from '../components/ui/index';
import { useDocuments, useAllItems } from '../lib/queries';
import type { RailLink } from './types';
import type { TreeBadge } from '../components/TreeBadgeProvider';
import '../styles/laneA/collaboration.css';

export const laneANav: RailLink[] = [{ to: '/notifications', label: '알림함', Icon: Bell }];

export function NotificationSlot({ unread }: { unread: number }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!anchor.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('click', outside);
    return () => document.removeEventListener('click', outside);
  }, [open]);
  return <div className="a-notification-anchor" ref={anchor} onKeyDown={(event) => {
    if (event.key === 'Escape' && open) { setOpen(false); anchor.current?.querySelector('button')?.focus(); }
  }}>
    <IconButton label={unread ? `알림 ${unread}개 읽지 않음` : '알림'} aria-expanded={open} onClick={() => setOpen(!open)}><Bell size={18} /></IconButton>
    {unread > 0 && <span className="a-notification-dot" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
    {open && <div className="a-notification-popover"><NotificationFeed compact onNavigate={() => setOpen(false)} /></div>}
  </div>;
}

export function useTreeBadgeRenderer(): TreeBadge {
  const { data: docs } = useDocuments();
  const { data: items } = useAllItems();
  return useCallback((kind, id) => {
    if (kind === 'document') {
      const doc = docs?.find((row) => row.id === id);
      if (doc?.publish_state !== 'published' && doc?.is_ai_author) return <Badge tone="info">AI 초안</Badge>;
    }
    if (kind === 'item' && items?.find((row) => row.id === id)?.is_outdated) return <Badge tone="warn">새 버전</Badge>;
    return null;
  }, [docs, items]);
}
