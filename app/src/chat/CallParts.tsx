// DM 화면의 통화 부분(0.7.1): 머리의 통화 버튼, 진행 중인 통화 띠, 통화 중 화면 공유, 대화 안의 통화 기록 줄.
import { Phone, PhoneCall, PhoneMissed, PhoneOff } from 'lucide-react';
import { useToast } from '../components/ui';
import { IconButton } from '../components/ui/index';
import type { ChannelView, Message, User } from './protocol';
import type { ChatController } from './controller';
import { callManager, useCalls } from './CallHost';
import { useVoice, voiceClient } from './voice';
import { fmtTime } from '../v055/MessageList';
import { ScreenShareView } from '../voice/ScreenShareView';
import '../styles/chat/calls.css';

const isDmChannel = (c: ChannelView) => c.kind === 'dm' || c.kind === 'group_dm';

/** 머리의 통화 버튼: 통화가 없으면 걸기, 있으면 참여, 들어가 있으면 끊기 */
export function CallButton({ ctl, channel }: { ctl: ChatController; channel: ChannelView }) {
  const m = callManager(ctl);
  const calls = useCalls(m);
  const v = useVoice(voiceClient(ctl));
  if (!isDmChannel(channel) || channel.archived_at || !channel.me) return null;
  const live = calls.calls[channel.id];
  const inIt = v.channelId === channel.id && v.phase !== 'idle' && v.phase !== 'error';
  if (inIt || calls.outgoing === channel.id) {
    return <IconButton label="통화 끊기" className="ui-icon-button chat-call-end" onClick={() => void m.hangup()}><PhoneOff size={16} /></IconButton>;
  }
  if (live) {
    return <IconButton label="통화 참여" className="ui-icon-button chat-call-join" disabled={calls.busy} onClick={() => void m.answer(channel.id)}><PhoneCall size={16} /></IconButton>;
  }
  return <IconButton label="음성 통화" disabled={calls.busy} onClick={() => void m.start(channel.id)}><Phone size={16} /></IconButton>;
}

/** 진행 중인 통화 띠(내가 들어가 있지 않을 때) */
export function CallBanner({ ctl, channel, users }: { ctl: ChatController; channel: ChannelView; users: Record<string, User> }) {
  const m = callManager(ctl);
  const calls = useCalls(m);
  const v = useVoice(voiceClient(ctl));
  const live = calls.calls[channel.id];
  if (!live || !isDmChannel(channel)) return null;
  const inIt = v.channelId === channel.id && v.phase !== 'idle' && v.phase !== 'error';
  if (inIt || calls.outgoing === channel.id) return null;
  const n = channel.voice_user_ids.length;
  const caller = users[live.caller_id]?.display_name ?? '누군가';
  return <div className="chat-call-banner" role="status">
    <PhoneCall size={14} aria-hidden="true" />
    <span>{live.state === 'ringing' ? `${caller}님이 통화를 걸고 있습니다` : `통화 중${n ? ` · ${n}명` : ''}`}</span>
    <button type="button" className="chat-call-banner-join" disabled={calls.busy} onClick={() => void m.answer(channel.id)}>{live.state === 'ringing' ? '받기' : '참여'}</button>
  </div>;
}

/** DM 통화 중 화면 공유: 대화 위에 보인다. 공유가 없으면 자리를 차지하지 않는다 */
export function CallScreens({ ctl, channel, users }: { ctl: ChatController; channel: ChannelView; users: Record<string, User> }) {
  const voice = voiceClient(ctl);
  const v = useVoice(voice);
  const toast = useToast();
  if (!isDmChannel(channel) || v.channelId !== channel.id || !v.screens.length) return null;
  return <div className="chat-call-screens">
    <ScreenShareView screens={v.screens} nameOf={(u) => users[u]?.display_name ?? '알 수 없음'} voice={voice} onError={(t) => toast(t, 'err')} />
  </div>;
}

/** 서버가 남긴 통화 기록(시스템 메시지, 본문이 📞로 시작) */
export function isCallRecord(m: Message): boolean {
  return m.kind === 'system' && m.body.startsWith('📞') && !m.deleted_at;
}

export function CallRecord({ m, me }: { m: Message; me: string | undefined }) {
  const missed = /부재중|거절/.test(m.body);
  const text = m.body.replace(/^📞\s*/, '');
  const mine = !!me && m.user_id === me;
  return <div className={`chat-call-record${missed && !mine ? ' chat-call-missed' : ''}`} data-message-id={m.id} role="note">
    {missed ? <PhoneMissed size={14} aria-hidden="true" /> : <Phone size={14} aria-hidden="true" />}
    <span>{mine && missed ? (/거절/.test(text) ? '상대가 거절한 통화' : '상대가 받지 않은 통화') : text}</span>
    <time dateTime={m.created_at}>{fmtTime(m.created_at)}</time>
  </div>;
}
