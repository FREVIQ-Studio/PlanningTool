// 참여자 오른쪽 클릭 메뉴: 목소리와 화면 공유 소리 음량(0~200%)을 따로 조절하고 끈다. 이 PC에만 저장된다.
// '나에게만 음소거'는 둘 다 끈다. 공유 소리 줄은 그 사람이 소리와 함께 화면을 공유할 때만 보인다.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Mic, MicOff, MonitorOff, MonitorSpeaker, VolumeX } from 'lucide-react';
import { IconButton } from '../components/ui/index';
import { setStreamVolume, setUserVolume, useStreamVolume, useUserVolume, type UserVolume } from './prefs';
import './voice.css';

/** 소리 한 줄: 끄기 단추와 음량 막대. blocked면 다른 설정 때문에 어차피 들리지 않는다 */
function SoundRow({ label, name, v, silent, icon, offIcon, blocked, onToggle, onVolume }: {
  label: string; name: string; v: UserVolume; silent: boolean; icon: ReactNode; offIcon: ReactNode; blocked: boolean; onToggle: () => void; onVolume: (n: number) => void;
}) {
  const shown = silent ? 0 : v.volume;
  return <div className={`voice-sound-row${blocked ? ' blocked' : ''}`}>
    <IconButton label={`${label} ${silent ? '켜기' : '끄기'}`} aria-pressed={silent} disabled={blocked} onClick={onToggle}>{silent ? offIcon : icon}</IconButton>
    <label className="voice-slider">
      <span>{label}</span>
      <input type="range" min={0} max={200} step={5} value={shown} disabled={blocked} aria-label={`${name} ${label} 음량`} onChange={(e) => onVolume(Number(e.target.value))} />
      <output>{shown}%</output>
    </label>
  </div>;
}

export function UserVolumeMenu({ userId, name, x, y, stream = false, onClose }: {
  userId: string; name: string; x: number; y: number; /** 지금 소리와 함께 화면을 공유하는가 */ stream?: boolean; onClose: () => void;
}) {
  const u = useUserVolume(userId);
  const st = useStreamVolume(userId);
  const changed = u.volume !== 100 || u.muted || (stream && (st.volume !== 100 || st.muted));
  // 목소리를 껐다 켤 때 돌아갈 음량
  const last = useRef(u.volume || 100);
  if (u.volume) last.current = u.volume;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
  }, [x, y, stream]);
  useEffect(() => { ref.current?.querySelector<HTMLInputElement>('input[type=range]')?.focus(); }, []);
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
    <SoundRow label="목소리" name={name} v={u} silent={u.volume === 0} icon={<Mic size={15} />} offIcon={<MicOff size={15} />} blocked={u.muted}
      onToggle={() => setUserVolume(userId, { volume: u.volume ? 0 : last.current })} onVolume={(volume) => setUserVolume(userId, { volume })} />
    {stream && <SoundRow label="공유 소리" name={name} v={st} silent={st.muted || st.volume === 0} icon={<MonitorSpeaker size={15} />} offIcon={<MonitorOff size={15} />} blocked={u.muted}
      onToggle={() => setStreamVolume(userId, st.muted || st.volume ? { muted: !st.muted } : { volume: 100 })} onVolume={(volume) => setStreamVolume(userId, { volume, muted: false })} />}
    <label className="chat-check"><input type="checkbox" checked={u.muted} onChange={(e) => setUserVolume(userId, { muted: e.target.checked })} /> 나에게만 음소거{stream && ' (목소리와 공유 소리)'}</label>
    <button type="button" className="voice-link" disabled={!changed} onClick={() => { setUserVolume(userId, { volume: 100, muted: false }); if (stream) setStreamVolume(userId, { volume: 100, muted: false }); }}>되돌리기</button>
    <p className="muted small">이 PC에서만 바뀝니다.</p>
  </div>, document.body);
}

/** 참여자 칸을 감싸 오른쪽 클릭(또는 메뉴 키)으로 음량 메뉴를 연다. 나 자신이면 열지 않는다. screens는 지금 보이는 공유들 */
export function useUserVolumeMenu(screens: { identity: string; hasAudio: boolean }[] = []): [(userId: string, name: string) => (e: ReactMouseEvent) => void, ReactNode] {
  const [open, setOpen] = useState<{ userId: string; name: string; x: number; y: number } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const onMenu = (userId: string, name: string) => (e: ReactMouseEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const keyboard = e.clientX === 0 && e.clientY === 0;
    setOpen({ userId, name, x: keyboard ? r.left : e.clientX, y: keyboard ? r.bottom : e.clientY });
  };
  const node = open ? <UserVolumeMenu {...open} stream={screens.some((s) => s.identity === open.userId && s.hasAudio)} onClose={close} /> : null;
  return [onMenu, node];
}

/** 사람별 음소거·음량 표시(참여자 이름 옆) */
export function UserVolumeBadge({ userId }: { userId: string }) {
  const u = useUserVolume(userId);
  if (u.muted) return <VolumeX size={12} className="voice-user-muted" aria-label="내가 음소거함" />;
  if (u.volume === 0) return <VolumeX size={12} className="voice-user-muted" aria-label="내가 목소리를 끔" />;
  if (u.volume !== 100) return <span className="voice-user-vol" title="내 PC 음량">{u.volume}%</span>;
  return null;
}
