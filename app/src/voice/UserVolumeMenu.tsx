// 참여자 오른쪽 클릭 메뉴: 사람별 음량(0~200%)과 음소거. 이 PC에만 저장된다.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { VolumeX } from 'lucide-react';
import { setUserVolume, useUserVolume } from './prefs';
import './voice.css';

export function UserVolumeMenu({ userId, name, x, y, onClose }: { userId: string; name: string; x: number; y: number; onClose: () => void }) {
  const u = useUserVolume(userId);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
    el.querySelector<HTMLInputElement>('input[type=range]')?.focus();
  }, [x, y]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', away, true);
    window.addEventListener('keydown', esc);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', away, true);
      window.removeEventListener('keydown', esc);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  return createPortal(<div ref={ref} className="voice-user-menu" role="dialog" aria-label={`${name} 음량 메뉴`} style={pos}>
    <strong>{name}</strong>
    <label className="voice-slider">
      <span>음량</span>
      <input type="range" min={0} max={200} step={5} value={u.volume} aria-label={`${name} 음량`} onChange={(e) => setUserVolume(userId, { volume: Number(e.target.value) })} />
      <output>{u.volume}%</output>
    </label>
    <label className="chat-check"><input type="checkbox" checked={u.muted} onChange={(e) => setUserVolume(userId, { muted: e.target.checked })} /> 음소거 (나에게만)</label>
    {(u.volume !== 100 || u.muted) && <button type="button" className="voice-link" onClick={() => setUserVolume(userId, { volume: 100, muted: false })}>되돌리기</button>}
    <p className="muted small">이 PC에서만 바뀝니다.</p>
  </div>, document.body);
}

/** 참여자 칸을 감싸 오른쪽 클릭(또는 메뉴 키)으로 음량 메뉴를 연다. 나 자신이면 열지 않는다 */
export function useUserVolumeMenu(): [(userId: string, name: string) => (e: ReactMouseEvent) => void, ReactNode] {
  const [open, setOpen] = useState<{ userId: string; name: string; x: number; y: number } | null>(null);
  const onMenu = (userId: string, name: string) => (e: ReactMouseEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const keyboard = e.clientX === 0 && e.clientY === 0;
    setOpen({ userId, name, x: keyboard ? r.left : e.clientX, y: keyboard ? r.bottom : e.clientY });
  };
  const node = open ? <UserVolumeMenu {...open} onClose={() => setOpen(null)} /> : null;
  return [onMenu, node];
}

/** 사람별 음소거·음량 표시(참여자 이름 옆) */
export function UserVolumeBadge({ userId }: { userId: string }) {
  const u = useUserVolume(userId);
  if (u.muted) return <VolumeX size={12} className="voice-user-muted" aria-label="내가 음소거함" />;
  if (u.volume !== 100) return <span className="voice-user-vol" title="내 PC 음량">{u.volume}%</span>;
  return null;
}
