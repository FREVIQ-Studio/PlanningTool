// 음성 채널 화면 (selfhost-voice-design 4.3, 0.7.x 음성 고도화): 채널 화면, 사이드바 참여자 목록, 패널 아래 음성 막대.
// 참여자를 오른쪽 클릭하면 사람별 음량(이 PC)을 바꾼다. 화면 공유를 보고 크게 보기·전체화면·팝업창으로 뺀다.
import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Headphones, HeadphoneOff, Mic, MicOff, Monitor, MonitorOff, PhoneOff, Settings, Signal, Volume2 } from 'lucide-react';
import { useToast } from '../components/ui';
import { Button, Dialog, IconButton } from '../components/ui/index';
import type { ChannelView } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, type ChatData } from './store';
import { useVoice, voiceClient, type VoiceClient, type VoiceState } from './voice';
import { useVoicePrefs } from '../voice/prefs';
import { latencyLevel, latencyText } from './calls';
import { comboLabel } from '../voice/ptt';
import { UserVolumeBadge, useUserVolumeMenu } from '../voice/UserVolumeMenu';
import { VoiceStateMark } from '../voice/VoiceStateMark';
import { ScreenShareView } from '../voice/ScreenShareView';
import { ShareQualityMenu } from '../voice/ShareQualityMenu';
import { VoiceSettingsPanel } from '../voice/VoiceSettingsPanel';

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

/** 음성 설정 대화상자(설정창 '음성·비디오'와 같은 패널) */
export function VoiceSettingsButton({ size = 16 }: { size?: number }) {
  const [open, setOpen] = useState(false);
  return <>
    <IconButton label="음성 설정" onClick={() => setOpen(true)}><Settings size={size} /></IconButton>
    {open && <Dialog title="음성·비디오 설정" wide onClose={() => setOpen(false)}><VoiceSettingsPanel /></Dialog>}
  </>;
}

/** 화면 공유 단추: 화질을 고르면 시작한다. 서버가 아직 허락하지 않으면(옛 서버) 눌리지 않는다 */
export function ScreenShareButton({ voice, v, icon }: { voice: VoiceClient; v: VoiceState; icon?: boolean }) {
  const label = v.screenSharing ? '화면 공유 중지' : '화면 공유';
  const title = v.canScreenShare ? label : '메신저 서버를 업데이트하면 화면을 공유할 수 있습니다';
  const glyph = v.screenSharing ? <MonitorOff size={icon ? 16 : 14} /> : <Monitor size={icon ? 16 : 14} />;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { shareQuality } = useVoicePrefs();
  const close = useCallback(() => setAnchor(null), []);
  const props = {
    title, disabled: !v.canScreenShare && !v.screenSharing,
    ...(v.screenSharing ? {} : { 'aria-haspopup': 'menu' as const, 'aria-expanded': !!anchor }),
    onClick: (e: ReactMouseEvent<HTMLElement>) => {
      if (v.screenSharing) void voice.stopScreenShare();
      else setAnchor(anchor ? null : e.currentTarget);
    },
  };
  const menu = anchor && !v.screenSharing && <ShareQualityMenu anchor={anchor} value={shareQuality} onClose={close} onPick={(q) => void voice.startScreenShare(q)} />;
  if (icon) return <><IconButton label={label} {...props} className={`ui-icon-button${v.screenSharing ? ' live' : ''}`}>{glyph}</IconButton>{menu}</>;
  return <><Button {...props} aria-pressed={v.screenSharing}>{glyph} {label}</Button>{menu}</>;
}

function PttHint({ v }: { v: VoiceState }) {
  const p = useVoicePrefs();
  if (p.talkMode !== 'ptt' || v.muted || v.deafened) return null;
  return <span className={`chat-voice-ptt${v.pttHeld ? ' on' : ''}`}>{p.pttKey ? (v.pttHeld ? '말하는 중' : `${comboLabel(p.pttKey)} 키를 누르고 말하세요`) : '설정에서 푸시투톡 키를 정하세요'}</span>;
}

/** tools: 머리 오른쪽에 둘 단추(채팅 열기) */
export function VoiceRoom({ ctl, data, channel, tools }: { ctl: ChatController; data: ChatData; channel: ChannelView; tools?: React.ReactNode }) {
  const voice = voiceClient(ctl);
  const v = useVoice(voice);
  const toast = useToast();
  const [onMenu, menu] = useUserVolumeMenu(v.screens);
  const name = channelTitle(channel, data.users, data.me?.id);
  const here = v.channelId === channel.id;
  const inRoom = here && (v.phase === 'connected' || v.phase === 'reconnecting');
  const busy = here && v.phase === 'connecting';
  const list = people(channel, data, v);
  const archived = !!channel.archived_at;
  const me = data.me?.id;
  const nameOf = (u: string) => data.users[u]?.display_name ?? '알 수 없음';
  const screens = inRoom ? v.screens : [];
  return <section className="chat-conv chat-voice" aria-label={`${name} 음성 채널`}>
    <header className="chat-conv-head"><h2><Volume2 size={16} /><span>{name}</span></h2>
      {channel.topic && <span className="chat-topic" title={channel.topic}>{channel.topic}</span>}
      {tools && <div className="chat-conv-tools">{tools}</div>}
    </header>
    <div className={`chat-voice-body${screens.length ? ' has-screens' : ''}`}>
      <ScreenShareView screens={screens} nameOf={nameOf} voice={voice} onError={(t) => toast(t, 'err')} />
      {list.length > 0
        ? <ul className="chat-voice-people" aria-label="지금 있는 사람">
          {list.map((u) => {
            const n = nameOf(u);
            const talking = here && v.speaking.includes(u);
            const mine = u === me;
            return <li key={u} className={`chat-voice-person${talking ? ' speaking' : ''}`}
              onContextMenu={mine ? undefined : onMenu(u, n)} title={mine ? undefined : '오른쪽 클릭: 음량'}>
              <span className="chat-voice-avatar" aria-hidden="true">{initial(n)}</span>
              <span>{n}{mine ? ' (나)' : ''} {inRoom && <VoiceStateMark {...(mine ? v : v.peers[u])} />}{!mine && <UserVolumeBadge userId={u} />}
              </span>
            </li>;
          })}
        </ul>
        : <p>아직 아무도 없습니다.</p>}
      {here && v.error && <p className="chat-voice-error" role="alert">{v.error}</p>}
      {inRoom && <PttHint v={v} />}
      <div className="chat-voice-actions">
        {archived ? <p>보관된 채널입니다.</p>
          : inRoom ? <>
            <Button onClick={() => void voice.toggleMute()} aria-pressed={v.muted}>{v.muted ? <><MicOff size={14} /> 마이크 켜기</> : <><Mic size={14} /> 마이크 끄기</>}</Button>
            <Button onClick={() => void voice.toggleDeafen()} aria-pressed={v.deafened}>{v.deafened ? <><HeadphoneOff size={14} /> 헤드셋 켜기</> : <><Headphones size={14} /> 헤드셋 끄기</>}</Button>
            <ScreenShareButton voice={voice} v={v} />
            <Button variant="danger" onClick={() => void voice.leave()}><PhoneOff size={14} /> 나가기</Button>
          </>
          : <Button variant="primary" disabled={busy} onClick={() => void voice.join(channel.id)}>{busy ? '연결 중…' : <><Volume2 size={14} /> 참여</>}</Button>}
        <VoiceSettingsButton />
      </div>
      <p className="muted small">들어가면 바로 말할 수 있습니다. 마이크 권한은 처음 한 번 묻습니다. 다른 사람을 오른쪽 클릭하면 그 사람 목소리와 공유 소리를 내 PC에서만 바꿉니다.</p>
    </div>
    {menu}
  </section>;
}

/** 사이드바: 음성 채널 아래 지금 있는 사람 */
export function VoicePeople({ ctl, data, channel }: { ctl: ChatController; data: ChatData; channel: ChannelView }) {
  const v = useVoice(voiceClient(ctl));
  const [onMenu, menu] = useUserVolumeMenu(v.channelId === channel.id ? v.screens : []);
  const list = people(channel, data, v);
  if (!list.length) return null;
  const me = data.me?.id;
  return <ul className="chat-ch-voice-people" aria-label={`${channelTitle(channel, data.users, data.me?.id)}에 있는 사람`}>
    {list.map((u) => {
      const n = data.users[u]?.display_name ?? '알 수 없음';
      const sharing = v.channelId === channel.id && v.screens.some((s) => s.identity === u);
      return <li key={u} className={v.channelId === channel.id && v.speaking.includes(u) ? 'speaking' : ''} onContextMenu={u === me ? undefined : onMenu(u, n)}>
        <Volume2 size={11} aria-hidden="true" />{n}{sharing && <Monitor size={11} aria-label="화면 공유 중" />}{v.channelId === channel.id && v.phase === 'connected' && <VoiceStateMark size={11} {...(u === me ? v : v.peers[u])} />}{u !== me && <UserVolumeBadge userId={u} />}
      </li>;
    })}
    {menu}
  </ul>;
}

/** 연결 상태 아이콘(0.7.2): 글자 대신 신호 아이콘. 마우스를 올리면 상태와 지연 시간이 보인다 */
function VoiceSignal({ voice, v }: { voice: VoiceClient; v: VoiceState }) {
  const [ms, setMs] = useState<number | null>(null);
  const connected = v.phase === 'connected';
  useEffect(() => {
    if (!connected) { setMs(null); return; }
    let gone = false;
    const read = () => { void voice.latency().then((x) => { if (!gone) setMs(x); }).catch(() => {}); };
    read();
    const t = setInterval(read, 5000);
    return () => { gone = true; clearInterval(t); };
  }, [connected, voice]);
  const level = connected ? (ms === null ? 'good' : latencyLevel(ms)) : v.phase === 'error' ? 'poor' : 'unknown';
  const text = connected ? `${PHASE_TEXT.connected} · ${latencyText(ms)}` : PHASE_TEXT[v.phase];
  return <span className={`chat-voice-signal chat-voice-signal-${level}${connected ? '' : ' chat-voice-signal-wait'}`} role="img" aria-label={text} title={text}>
    <Signal size={15} />
  </span>;
}

/** 패널 아래 음성 막대: 들어가 있는 동안만 */
export function VoiceBar({ ctl, data }: { ctl: ChatController; data: ChatData }) {
  const voice = voiceClient(ctl);
  const v = useVoice(voice);
  if (v.channelId === null || v.phase === 'idle') return null;
  const c = data.channels[v.channelId];
  const name = c ? channelTitle(c, data.users, data.me?.id) : '음성 채널';
  return <div className="chat-voicebar" role="region" aria-label="음성 연결">
    <VoiceSignal voice={voice} v={v} />
    <div className="chat-voicebar-info">
      <span title={v.error ?? name}>{v.phase === 'error' ? v.error : name}</span>
    </div>
    {v.phase !== 'error' && <>
      <IconButton label={v.muted ? '마이크 켜기' : '마이크 끄기'} className={`ui-icon-button${v.muted ? ' on' : ''}`} onClick={() => void voice.toggleMute()}>
        {v.muted ? <MicOff size={16} /> : <Mic size={16} />}</IconButton>
      <IconButton label={v.deafened ? '헤드셋 켜기' : '헤드셋 끄기'} className={`ui-icon-button${v.deafened ? ' on' : ''}`} onClick={() => void voice.toggleDeafen()}>
        {v.deafened ? <HeadphoneOff size={16} /> : <Headphones size={16} />}</IconButton>
      {(v.canScreenShare || v.screenSharing) && <ScreenShareButton voice={voice} v={v} icon />}
    </>}
    <VoiceSettingsButton />
    <IconButton label={v.phase === 'error' ? '닫기' : '나가기'} onClick={() => void voice.leave()}><PhoneOff size={16} /></IconButton>
  </div>;
}
