// 음성 채널 옆 채팅 (selfhost-voice-design 5.4): 통화·화면 공유를 보면서 글, 파일, 스크린샷, DOC-·ISSUE- 카드를 주고받는다.
// - 왼쪽은 음성 화면(VoiceRoom) 그대로, 오른쪽에 일반 채널과 같은 대화(Conversation)를 붙인다. 스레드는 같은 자리에서 열린다.
// - 처음에는 음성에 들어가 있을 때만 펼친다. 한 번 열거나 닫으면 그 선택을 이 PC에 기억한다.
// - 메시지 링크(?m=, ?t=)로 들어오면 펼친다. 서버가 아직 모르면(서버 0.4.0까지) 단추와 패널을 숨긴다.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { MessageSquareText } from 'lucide-react';
import { IconButton } from '../components/ui/index';
import { SERVER_FEATURES, type ChannelView, type Message } from './protocol';
import type { ChatController } from './controller';
import { hasFeature, type ChatData } from './store';
import { useVoice, voiceClient } from './voice';
import { VoiceRoom } from './VoiceRoom';
import { Conversation, ThreadPanel } from './Conversation';

const openKey = (uid: string) => `folio.chat.voice-chat-open.${uid}`;

function readOpen(uid: string | undefined): boolean | null {
  try {
    const v = uid ? localStorage.getItem(openKey(uid)) : null;
    return v === '1' ? true : v === '0' ? false : null;
  } catch { return null; }
}

export function VoiceChatToggle({ channel, open, onToggle }: { channel: ChannelView; open: boolean; onToggle: () => void }) {
  const unread = open ? 0 : channel.me?.unread_count ?? 0;
  const mention = open ? 0 : channel.me?.mention_count ?? 0;
  const label = open ? '채팅 닫기' : unread ? `채팅 열기 (안 읽은 메시지 ${unread}개)` : '채팅 열기';
  return <span className="chat-voice-chat-toggle">
    <IconButton label={label} aria-pressed={open} onClick={onToggle}><MessageSquareText size={16} /></IconButton>
    {unread > 0 && <span className={mention ? 'chat-ch-badge' : 'chat-voice-chat-dot'} aria-hidden="true">{mention ? (mention > 99 ? '99+' : mention) : ''}</span>}
  </span>;
}

/** 스레드가 열려 있는 동안에도 이 채널을 보고 있는 것으로 둔다(알림 창, 다시 맞춘 뒤 다시 읽기) */
function VoiceThread({ ctl, data, channel, threadId, onClose, readOnly }: {
  ctl: ChatController; data: ChatData; channel: ChannelView; threadId: number; onClose: () => void; readOnly: boolean;
}) {
  useEffect(() => {
    ctl.setOpen(channel.id, threadId);
    return () => ctl.setOpen(null, null);
  }, [ctl, channel.id, threadId]);
  return <ThreadPanel ctl={ctl} data={data} rootId={threadId} channel={channel} onClose={onClose} readOnly={readOnly} />;
}

export function VoiceChannel({ ctl, data, channel, uid, focusId, threadId, onOpenThread, onCloseThread, readOnly }: {
  ctl: ChatController;
  data: ChatData;
  channel: ChannelView;
  uid: string | undefined;
  focusId: number | null;
  threadId: number | null;
  onOpenThread: (m: Message) => void;
  onCloseThread: () => void;
  readOnly: boolean;
}) {
  const v = useVoice(voiceClient(ctl));
  const [sp, setSp] = useSearchParams();
  const [chosen, setChosen] = useState(() => readOpen(uid));
  const supported = hasFeature(data, SERVER_FEATURES.voiceChat);
  const inRoom = v.channelId === channel.id && (v.phase === 'connected' || v.phase === 'reconnecting');
  const open = supported && (!!focusId || !!threadId || (chosen ?? inRoom));

  const choose = (next: boolean) => {
    setChosen(next);
    try { if (uid) localStorage.setItem(openKey(uid), next ? '1' : '0'); } catch { /* 이번 실행만 */ }
    // 링크로 펼친 것이면 주소에서도 지워야 닫힌다
    if (!next && (sp.has('m') || sp.has('t'))) {
      const rest = new URLSearchParams(sp);
      rest.delete('m');
      rest.delete('t');
      setSp(rest, { replace: true });
    }
  };

  return <div className="chat-voice-split">
    <VoiceRoom ctl={ctl} data={data} channel={channel}
      tools={supported ? <VoiceChatToggle channel={channel} open={open} onToggle={() => choose(!open)} /> : undefined} />
    {open && <div className="chat-voice-chat">
      {threadId
        ? <VoiceThread key={threadId} ctl={ctl} data={data} channel={channel} threadId={threadId} onClose={onCloseThread} readOnly={readOnly} />
        : <Conversation ctl={ctl} data={data} channel={channel} focusId={focusId} threadId={null} onOpenThread={onOpenThread}
          readOnly={readOnly} onClosePanel={() => choose(false)} />}
    </div>}
  </div>;
}
