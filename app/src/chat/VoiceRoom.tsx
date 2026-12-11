// 음성 채널 화면 (selfhost-voice-design 4.3): 채널 화면, 사이드바 참여자 목록, 패널 아래 음성 막대.
import { Headphones, HeadphoneOff, Mic, MicOff, PhoneOff, Volume2 } from 'lucide-react';
import { Button, IconButton } from '../components/ui/index';
import type { ChannelView } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, type ChatData } from './store';
import { useVoice, voiceClient, type VoiceState } from './voice';

const PHASE_TEXT: Record<VoiceState['phase'], string> = {
  idle: '', connecting: '연결 중…', connected: '음성 연결됨', reconnecting: '다시 연결하는 중…', error: '연결 실패',
};

function initial(name: string): string {
  return [...name.trim()][0] ?? '?';
}

/** 지금 음성 채널에 있는 사람(서버가 알린 목록). 내가 들어가 있으면 나를 맨 앞에 */
function people(channel: ChannelView, data: ChatData, v: VoiceState): string[] {
  const me = data.me?.id;
  const list = [...channel.voice_user_ids];
  if (me && v.channelId === channel.id && v.phase === 'connected' && !list.includes(me)) list.unshift(me);
  return me && list.includes(me) ? [me, ...list.filter((u) => u !== me)] : list;
}

export function VoiceRoom({ ctl, data, channel }: { ctl: ChatController; data: ChatData; channel: ChannelView }) {
  const voice = voiceClient(ctl);
  const v = useVoice(voice);
  const name = channelTitle(channel, data.users, data.me?.id);
  const here = v.channelId === channel.id;
  const inRoom = here && (v.phase === 'connected' || v.phase === 'reconnecting');
  const busy = here && v.phase === 'connecting';
  const list = people(channel, data, v);
  const archived = !!channel.archived_at;
  return <section className="chat-conv chat-voice" aria-label={`${name} 음성 채널`}>
    <header className="chat-conv-head"><h2><Volume2 size={16} /><span>{name}</span></h2>
      {channel.topic && <span className="chat-topic" title={channel.topic}>{channel.topic}</span>}
    </header>
    <div className="chat-voice-body">
      {list.length > 0
        ? <ul className="chat-voice-people" aria-label="지금 있는 사람">
          {list.map((u) => {
            const n = data.users[u]?.display_name ?? '알 수 없음';
            const talking = here && v.speaking.includes(u);
            return <li key={u} className={`chat-voice-person${talking ? ' speaking' : ''}`}>
              <span className="chat-voice-avatar" aria-hidden="true">{initial(n)}</span>
              <span>{n}{u === data.me?.id ? ' (나)' : ''}</span>
            </li>;
          })}
        </ul>
        : <p>아직 아무도 없습니다.</p>}
      {here && v.error && <p className="chat-voice-error" role="alert">{v.error}</p>}
      <div className="chat-voice-actions">
        {archived ? <p>보관된 채널입니다.</p>
          : inRoom ? <>
            <Button onClick={() => void voice.toggleMute()} aria-pressed={v.muted}>{v.muted ? <><MicOff size={14} /> 마이크 켜기</> : <><Mic size={14} /> 마이크 끄기</>}</Button>
            <Button variant="danger" onClick={() => void voice.leave()}><PhoneOff size={14} /> 나가기</Button>
          </>
          : <Button variant="primary" disabled={busy} onClick={() => void voice.join(channel.id)}>{busy ? '연결 중…' : <><Volume2 size={14} /> 참여</>}</Button>}
      </div>
      <p className="muted small">들어가면 바로 말할 수 있습니다. 마이크 권한은 처음 한 번 묻습니다.</p>
    </div>
  </section>;
}

/** 사이드바: 음성 채널 아래 지금 있는 사람 */
export function VoicePeople({ ctl, data, channel }: { ctl: ChatController; data: ChatData; channel: ChannelView }) {
  const v = useVoice(voiceClient(ctl));
  const list = people(channel, data, v);
  if (!list.length) return null;
  return <ul className="chat-ch-voice-people" aria-label={`${channelTitle(channel, data.users, data.me?.id)}에 있는 사람`}>
    {list.map((u) => <li key={u} className={v.channelId === channel.id && v.speaking.includes(u) ? 'speaking' : ''}>
      <Volume2 size={11} aria-hidden="true" />{data.users[u]?.display_name ?? '알 수 없음'}
    </li>)}
  </ul>;
}

/** 패널 아래 음성 막대: 들어가 있는 동안만 */
export function VoiceBar({ ctl, data }: { ctl: ChatController; data: ChatData }) {
  const voice = voiceClient(ctl);
  const v = useVoice(voice);
  if (v.channelId === null || v.phase === 'idle') return null;
  const c = data.channels[v.channelId];
  const name = c ? channelTitle(c, data.users, data.me?.id) : '음성 채널';
  return <div className="chat-voicebar" role="region" aria-label="음성 연결">
    <div className="chat-voicebar-info">
      <strong>{PHASE_TEXT[v.phase]}</strong>
      <span title={v.error ?? name}>{v.phase === 'error' ? v.error : name}</span>
    </div>
    {v.phase !== 'error' && <>
      <IconButton label={v.muted ? '마이크 켜기' : '마이크 끄기'} className={`ui-icon-button${v.muted ? ' on' : ''}`} onClick={() => void voice.toggleMute()}>
        {v.muted ? <MicOff size={16} /> : <Mic size={16} />}</IconButton>
      <IconButton label={v.deafened ? '소리 켜기' : '소리 끄기'} className={`ui-icon-button${v.deafened ? ' on' : ''}`} onClick={() => void voice.toggleDeafen()}>
        {v.deafened ? <HeadphoneOff size={16} /> : <Headphones size={16} />}</IconButton>
    </>}
    <IconButton label={v.phase === 'error' ? '닫기' : '나가기'} onClick={() => void voice.leave()}><PhoneOff size={16} /></IconButton>
  </div>;
}
