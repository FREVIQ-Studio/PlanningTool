// 메시지 도구 끝의 "더 보기"(⋯) 메뉴: 이슈 만들기, 메시지 링크 복사, 답글 알림 받기·끄기.
// 목록이 가상 스크롤이라 메뉴는 body에 띄우고, 이슈 창은 ChatProvider 쪽(MessageIssueHost)에서 연다(줄이 사라져도 쓰던 글이 남게).
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { CircleDot, Ellipsis, Link2 } from 'lucide-react';
import { useToast } from '../components/ui';
import { useAuth } from '../auth/AuthProvider';
import { shareText } from '../lib/shareCode';
import { placePopover } from '../v055/EmojiPicker';
import type { Message } from './protocol';
import type { ChatController } from './controller';
import { openMessageIssue } from './MessageIssue';
import { isPublicChannel } from './quote';
import { canThreadNotify } from './threadNotify';
import { ThreadNotifyItem } from './ThreadNotifyButton';

export function MessageMenu({ m, ctl }: { m: Message; ctl: ChatController }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={anchor} type="button" className="v055-tool" aria-label="더 보기" title="더 보기" aria-haspopup="menu" aria-expanded={open}
      onClick={() => setOpen((v) => !v)}><Ellipsis size={15} /></button>
    {open && <MenuPop m={m} ctl={ctl} anchor={anchor} onClose={() => setOpen(false)} />}
  </>;
}

function MenuPop({ m, ctl, anchor, onClose }: { m: Message; ctl: ChatController; anchor: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const toast = useToast();
  const { canParticipate, offline } = useAuth();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor.current) return;
    setPos(placePopover(anchor.current.getBoundingClientRect(), { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [anchor]);
  const shown = !!pos;
  useEffect(() => { if (shown) ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus(); }, [shown]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.current?.contains(t)) close.current();
    };
    const shut = () => close.current();
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('wheel', shut, { passive: true });
    window.addEventListener('resize', shut);
    window.addEventListener('blur', shut);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('wheel', shut);
      window.removeEventListener('resize', shut);
      window.removeEventListener('blur', shut);
    };
  }, [anchor]);

  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); onClose(); anchor.current?.focus(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  const copy = async () => {
    onClose();
    const c = ctl.store.get().channels[m.channel_id];
    const title = isPublicChannel(c) ? `#${c?.name} 메시지` : '메신저 메시지';
    try {
      await navigator.clipboard.writeText(shareText(title, { kind: 'msg', id: m.id }));
      toast('메시지 링크를 복사했습니다. 이 대화를 볼 수 있는 사람만 열립니다.');
    } catch { toast('링크를 복사하지 못했습니다.', 'err'); }
  };
  const canIssue = canParticipate && !offline;
  return createPortal(<div ref={ref} role="menu" aria-label="메시지 메뉴" className="chat-cm chat-cm-root" onKeyDown={key} onContextMenu={(e) => e.preventDefault()}
    style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? undefined : 'hidden' }}>
    <button type="button" role="menuitem" className="chat-cm-item" disabled={!canIssue} title={canIssue ? undefined : offline ? '오프라인에서는 이슈를 만들 수 없습니다' : '이슈를 만들 권한이 없습니다'}
      onClick={() => { onClose(); openMessageIssue(m); }}><CircleDot size={15} /><span>이슈 만들기</span></button>
    <button type="button" role="menuitem" className="chat-cm-item" onClick={() => void copy()}><Link2 size={15} /><span>메시지 링크 복사</span></button>
    {canThreadNotify(ctl, m) && <ThreadNotifyItem ctl={ctl} root={m} onClose={onClose} />}
  </div>, document.body);
}
