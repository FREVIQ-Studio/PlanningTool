// 메신저 화면의 알림 메뉴(0.6.3): 메신저 알림 켜기·끄기와 알림 소리(미리 듣기·크기)
import { useEffect, useRef } from 'react';
import { SoundSettings } from '../notify/SoundSettings';
import { setChatNotify, useChatNotify } from './notifyPrefs';

export function NotifySoundMenu({ uid, x, y, onClose }: { uid: string | undefined; x: number; y: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const on = useChatNotify(uid);
  useEffect(() => {
    const down = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as Element).closest?.('.chat-notify-sound')) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    ref.current?.querySelector<HTMLElement>('input, select')?.focus();
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [onClose]);
  const left = Math.max(8, Math.min(x, window.innerWidth - 308));
  return <div ref={ref} className="fn-notify-pop" role="dialog" aria-label="메신저 알림" style={{ left, top: y }}>
    <h4>메신저 알림</h4>
    <label className="fn-notify-switch">
      <input type="checkbox" checked={on} disabled={!uid} onChange={(e) => uid && setChatNotify(uid, e.target.checked)} />
      이 PC에서 메신저 알림 받기
    </label>
    <SoundSettings uid={uid} compact />
    <p>알림 창은 화면 오른쪽 아래에 뜹니다(트레이에 있어도). 채널별 알림은 채널을 오른쪽 클릭해 바꿉니다. 소리 설정은 Folio 알림에도 쓰입니다.</p>
  </div>;
}
