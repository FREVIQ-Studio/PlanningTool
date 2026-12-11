// 음성 채널 (selfhost-voice-design 4장). 음성 서버(LiveKit)가 붙기 전에는 안내만 보인다.
import { Volume2 } from 'lucide-react';
import type { ChannelView } from './protocol';
import type { ChatController } from './controller';
import { channelTitle, type ChatData } from './store';

export function VoiceRoom({ data, channel }: { ctl: ChatController; data: ChatData; channel: ChannelView }) {
  const name = channelTitle(channel, data.users, data.me?.id);
  const here = channel.voice_user_ids.map((u) => data.users[u]?.display_name ?? '알 수 없음');
  return <section className="chat-conv chat-voice" aria-label={`${name} 음성 채널`}>
    <header className="chat-conv-head"><h2><Volume2 size={16} /><span>{name}</span></h2>
      {channel.topic && <span className="chat-topic" title={channel.topic}>{channel.topic}</span>}
    </header>
    <div className="chat-voice-body">
      <p>음성 채널입니다. 음성 대화는 서버에 음성 기능이 켜지면 쓸 수 있습니다.</p>
      {here.length > 0 && <p className="muted">지금 있는 사람: {here.join(', ')}</p>}
    </div>
  </section>;
}
