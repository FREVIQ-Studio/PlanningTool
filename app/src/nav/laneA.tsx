import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { NotificationFeed } from '../components/laneA/Notifications';
import { useGate } from '../notify/gateStore';
import { GateStatus } from '../notify/GateStatus';
import { useAuth } from '../auth/AuthProvider';
import { Badge, IconButton } from '../components/ui/index';
import { useDocuments, useAllItems } from '../lib/queries';
import type { RailLink } from './types';
import type { TreeBadge } from '../components/TreeBadgeProvider';
import '../styles/laneA/collaboration.css';

export const laneANav: RailLink[] = [{ to: '/notifications', label: '알림함', Icon: Bell }];

export function NotificationSlot({ unread }: { unread: number }) {
  const { profile } = useAuth();
  const held = !useGate().popup;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!anchor.current?.contains(event.target as Node)) setOpen(false);
    };
    // Esc는 포커스 위치와 상관없이 닫는다(열린 대화상자가 있으면 대화상자가 먼저 닫힌다).
    const esc = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      setOpen(false);
      anchor.current?.querySelector('button')?.focus();
    };
    document.addEventListener('click', outside);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('click', outside); document.removeEventListener('keydown', esc); };
  }, [open]);
  return <div className="a-notification-anchor" ref={anchor}>
    <IconButton label={`${unread ? `알림 ${unread}개 읽지 않음` : '알림'}${held ? ' · 알림 창 멈춤' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>{held ? <BellOff size={18} /> : <Bell size={18} />}</IconButton>
    {unread > 0 && <span className="a-notification-dot" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
    {open && <div className="a-notification-popover"><GateStatus uid={profile?.id} /><NotificationFeed compact onNavigate={() => setOpen(false)} /></div>}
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
