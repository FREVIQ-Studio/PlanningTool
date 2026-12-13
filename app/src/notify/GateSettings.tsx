// 설정 → 알림 → 알림 멈추기
import { BellOff } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { isTauri } from '../lib/native';
import { Card } from '../components/ui/index';
import { saveGatePrefs, useGatePrefs } from './gatePrefs';
import './gate-settings.css';

export function GateSettings() {
  const { profile } = useAuth();
  const uid = profile?.id;
  const p = useGatePrefs(uid);
  if (!isTauri) return null;
  return <Card className="fn-gate">
    <h3><BellOff size={16} aria-hidden /> 알림 멈추기 <small className="muted">이 PC·이 사용자</small></h3>
    <label className="v3-check">
      <input type="checkbox" checked={p.hideWhileSharing} disabled={!uid}
        onChange={(e) => { if (uid) saveGatePrefs(uid, { hideWhileSharing: e.target.checked }); }} />
      <span>내가 화면을 공유하는 동안 알림 창과 소리 멈추기
        <small className="muted">떠 있던 알림도 내립니다. 안 읽은 표시는 그대로 남고, 공유가 끝나면 다시 옵니다. 걸려 온 전화는 벨 없이 창만 뜨고, 다른 프로그램의 알림은 막지 않습니다.</small></span>
    </label>
  </Card>;
}
