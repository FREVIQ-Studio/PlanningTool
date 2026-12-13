// 참여자 이름 옆의 마이크·헤드셋 꺼짐 표시(음성 화면, 채널 목록).
import { HeadphoneOff, MicOff } from 'lucide-react';

export function VoiceStateMark({ muted, deafened, size = 12 }: { muted?: boolean; deafened?: boolean; size?: number }) {
  if (!muted && !deafened) return null;
  const label = deafened ? '헤드셋 끔' : '마이크 끔';
  return <span className="voice-state" role="img" aria-label={label} title={label}>{deafened ? <HeadphoneOff size={size} aria-hidden="true" /> : <MicOff size={size} aria-hidden="true" />}</span>;
}
