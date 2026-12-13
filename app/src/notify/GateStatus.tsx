// 지금 알림을 왜 멈췄는지 한 줄(알림 팝오버, 설정)
import { BellOff } from 'lucide-react';
import { useGate } from './gateStore';
import { useGatePrefs } from './gatePrefs';
import { quietUntil, untilText } from './quiet';
import './gate-settings.css';

export function GateStatus({ uid }: { uid: string | null | undefined }) {
  const gate = useGate();
  const { quiet } = useGatePrefs(uid);
  if (gate.popup) return null;
  const now = new Date();
  const until = gate.reasons.includes('quiet') ? quietUntil(quiet.rules, now) : null;
  const text = gate.reasons.includes('sharing')
    ? '화면을 공유하는 동안 알림 창과 소리를 멈췄습니다.'
    : `조용한 시간이라 알림 창과 소리를 멈췄습니다${until ? ` (${untilText(until, now)}까지)` : ''}.`;
  return <p className="fn-gate-status" role="status"><BellOff size={14} aria-hidden /> {text}</p>;
}
