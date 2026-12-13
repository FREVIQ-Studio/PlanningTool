// 메시지 링크 MSG-<번호> → /chat/m/<번호>. 서버에 메시지를 물어 채널 화면의 그 자리(답글이면 스레드)로 바꿔 간다.
// 볼 수 없는 메시지와 없는 메시지는 서버가 똑같이 404로 답한다(있는지도 알리지 않는다).
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Button } from '../components/ui/index';
import { useChatController, useChatData, useMessengerEnabled } from './ChatProvider';
import type { Message } from './protocol';
import { errorText, isChatError } from './transport';

export function messagePath(m: Pick<Message, 'id' | 'channel_id' | 'thread_root_id'>): string {
  return m.thread_root_id ? `/chat/c/${m.channel_id}?m=${m.thread_root_id}&t=${m.thread_root_id}` : `/chat/c/${m.channel_id}?m=${m.id}`;
}

export function MessageLinkPage() {
  const id = Number(useParams().id) || 0;
  const nav = useNavigate();
  const ctl = useChatController();
  const { enabled } = useMessengerEnabled();
  const { synced } = useChatData();
  const [error, setError] = useState<{ gone: boolean; text: string } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!ctl || !synced || !id) return;
    let live = true;
    setError(null);
    ctl.getMessage(id).then((m) => { if (live) nav(messagePath(m), { replace: true }); })
      .catch((e) => { if (live) setError({ gone: isChatError(e) && e.status === 404, text: errorText(e) }); });
    return () => { live = false; };
  }, [ctl, synced, id, nav, tries]);
  if (!enabled) return <div className="page"><h2>메신저 메시지</h2><p>메신저가 켜진 데스크톱 앱에서 열 수 있습니다.</p></div>;
  if (!id || error?.gone) {
    return <div className="page"><h2>볼 수 없는 메시지입니다</h2>
      <p className="muted">들어가지 않은 채널이나 다른 사람의 DM이거나, 없는 메시지입니다.</p>
      <Button onClick={() => nav('/chat')}>메신저 열기</Button></div>;
  }
  if (error) return <div className="page"><div className="banner err" role="alert">{error.text}</div><Button onClick={() => setTries((n) => n + 1)}>다시 시도</Button></div>;
  return <div className="page"><p className="muted" role="status">메시지를 찾는 중…</p></div>;
}
