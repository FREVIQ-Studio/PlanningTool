// 메신저 탭과 셸에 붙는 보이지 않는 부분 (설계 8.2, 9.1)
import { useEffect } from 'react';
import { MessagesSquare } from 'lucide-react';
import { useUnreadBadge } from '../lib/notificationReads';
import { showDesktopToast } from '../v3/desktopNotify';
import { useChatBadge, useChatController, useChatData } from '../chat/ChatProvider';
import { MyStatusRow } from '../chat/StatusView';
import { useChatNotify } from '../chat/notifyPrefs';
import { useAuth } from '../auth/AuthProvider';
import { startupSummary } from '../chat/store';

export const chatTab = { to: '/chat', label: '메신저', Icon: MessagesSquare, short: '메신저' };

/** 탭의 안 읽은 멘션·DM 수 */
export function ChatTabBadge() {
  const n = useChatBadge();
  if (!n) return null;
  return <span className="chat-ch-badge chat-tab-badge" aria-label={`메신저 안 읽은 멘션·DM ${n}개`}>{n > 99 ? '99+' : n}</span>;
}

/** 프로필 메뉴의 내 상태(자리 비움·방해 금지·한 줄 상태). 메신저가 꺼졌거나 서버가 모르면 없다 */
export function ChatStatusItem() {
  const ctl = useChatController();
  return ctl && <MyStatusRow ctl={ctl} className="ui-button" />;
}

let summarized = false;

/** 작업 표시줄 배지(기존 알림 + 메신저 멘션·DM)와 시작 때 요약 토스트 한 건.
 *  메신저 알림을 끄면(0.6.2) 배지의 메신저 몫과 요약 토스트를 뺀다 */
export function ChatShellEffects({ unread }: { unread: number | undefined }) {
  const { profile } = useAuth();
  const notifyOn = useChatNotify(profile?.id);
  const chat = useChatBadge();
  useUnreadBadge(unread === undefined ? undefined : unread + (notifyOn ? chat : 0));
  const data = useChatData();
  useEffect(() => {
    if (summarized || !data.synced) return;
    summarized = true;
    const s = startupSummary(data);
    if (!s || !notifyOn || data.prefs?.enabled === false) return;
    void showDesktopToast({ title: s, body: '메신저에서 확인하세요.', path: '/chat' }).catch(() => {});
  }, [data, notifyOn]);
  return null;
}
