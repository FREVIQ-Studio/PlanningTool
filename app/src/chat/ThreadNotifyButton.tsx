// 스레드 알림 단추: 스레드 머리의 종과 메시지 더 보기 메뉴의 한 줄
import { useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { useToast } from '../components/ui';
import { IconButton } from '../components/ui/index';
import type { ChatController } from './controller';
import type { Message } from './protocol';
import { threadNotifyText, useThreadNotify } from './threadNotify';
import { errorText } from './transport';

function useToggle(ctl: ChatController, root: Message) {
  const toast = useToast();
  const { on, set } = useThreadNotify(ctl, root);
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    setBusy(true);
    try { await set(!on); toast(threadNotifyText(ctl, root, !on)); } catch (e) { toast(errorText(e), 'err'); } finally { setBusy(false); }
  };
  return { on, busy, toggle };
}

export function ThreadNotifyButton({ ctl, root }: { ctl: ChatController; root: Message }) {
  const { on, busy, toggle } = useToggle(ctl, root);
  return <IconButton label={on ? '이 스레드의 답글 알림 끄기' : '이 스레드의 답글 알림 받기'} aria-pressed={!!on} disabled={busy || on === undefined} onClick={() => void toggle()}>
    {on ? <Bell size={16} /> : <BellOff size={16} />}</IconButton>;
}

export function ThreadNotifyItem({ ctl, root, onClose }: { ctl: ChatController; root: Message; onClose: () => void }) {
  const { on, toggle } = useToggle(ctl, root);
  return <button type="button" role="menuitem" className="chat-cm-item" disabled={on === undefined} onClick={() => { void toggle(); onClose(); }}>
    {on ? <BellOff size={15} /> : <Bell size={15} />}<span>{on ? '답글 알림 끄기' : '답글 알림 받기'}</span></button>;
}
