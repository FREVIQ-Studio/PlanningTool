// 화면 공유 영상 하나: 조작 막대(마우스를 올리면 보이고 멈추면 사라진다), 두 번 누르면 전체화면, 오른쪽 클릭 메뉴.
// 음성 채널·DM 통화 화면과 팝업창이 함께 쓴다. 팝업창에서는 다른 창의 문서에 그려지므로 ownerDocument를 쓴다.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { EyeOff, Maximize, Maximize2, Minimize, Minimize2, PictureInPicture2, Pin, PinOff, Undo2, Volume2, VolumeX } from 'lucide-react';
import { IconButton } from '../components/ui/index';
import type { ScreenShare } from '../chat/voice';
import { setStreamVolume, useStreamVolume, useUserVolume } from './prefs';
import { useClickOrDouble } from './useClickOrDouble';
import './voice.css';

/** 마우스를 멈춘 뒤 조작 막대와 커서를 숨기기까지 */
export const IDLE_MS = 2500;
function Video({ share }: { share: ScreenShare }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    share.attach(el);
    return () => share.detach(el);
  }, [share]);
  // 소리는 음성 쪽(공유 소리 음량)이 낸다. 영상만 보인다
  return <video ref={ref} autoPlay playsInline muted />;
}

interface Item { key: string; label: string; icon: ReactNode; run: () => void; /** 좁은 칸에서는 메뉴에만 */ wide?: boolean; pressed?: boolean; disabled?: boolean }

function ShareMenu({ at, items, volume, onClose }: { at: { x: number; y: number }; items: Item[]; volume: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  useLayoutEffect(() => {
    const el = ref.current;
    const win = el?.ownerDocument.defaultView;
    if (!el || !win) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(at.x, win.innerWidth - r.width - 8)), top: Math.max(8, Math.min(at.y, win.innerHeight - r.height - 8)) });
    el.querySelector('button')?.focus();
  }, [at]);
  useEffect(() => {
    const win = ref.current?.ownerDocument.defaultView;
    if (!win) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    win.addEventListener('mousedown', away, true);
    win.addEventListener('blur', onClose);
    return () => { win.removeEventListener('mousedown', away, true); win.removeEventListener('blur', onClose); };
  }, [onClose]);
  const move = (d: number) => {
    const all = [...(ref.current?.querySelectorAll('button') ?? [])];
    const i = all.indexOf(ref.current?.ownerDocument.activeElement as HTMLButtonElement);
    all[(i + d + all.length) % all.length]?.focus();
  };
  return <div ref={ref} className="voice-menu" role="menu" aria-label="화면 공유 메뉴" style={pos} onKeyDown={(e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
  }}>
    {items.map((i) => <button key={i.key} type="button" role="menuitem" disabled={i.disabled} onClick={() => { onClose(); i.run(); }}>{i.icon}{i.label}</button>)}
    {volume && <div className="voice-menu-volume">{volume}</div>}
  </div>;
}

export interface ScreenPlayerProps {
  share: ScreenShare;
  label: string;
  /** 통화 화면 안의 칸인가, 팝업창인가 */
  place: 'tile' | 'popout';
  full: boolean;
  onFull: (on: boolean) => void;
  onStop?: () => void;
  /** 칸: 크게·작게 보기, 팝업창으로 빼기 */
  big?: boolean;
  onBig?: () => void;
  onPopout?: () => void;
  /** 팝업창: 항상 위, 원래 자리로 */
  onTop?: boolean;
  onToggleTop?: () => void;
  onDock?: () => void;
}

export function ScreenPlayer({ share, label, place, full, onFull, onStop, big, onBig, onPopout, onTop, onToggleTop, onDock }: ScreenPlayerProps) {
  const fig = useRef<HTMLElement>(null);
  const [active, setActive] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const vol = useStreamVolume(share.identity);
  // 나에게만 음소거한 사람은 공유 소리도 들리지 않는다
  const userMuted = useUserVolume(share.identity).muted;
  useEffect(() => () => clearTimeout(timer.current), []);
  const wake = () => {
    setActive(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setActive(false), IDLE_MS);
  };
  const sleep = () => { clearTimeout(timer.current); setActive(false); };
  const toggleFull = () => onFull(!full);
  // 통화 화면의 칸은 맨 위 층(popover)으로 올려 창을 가득 채운다. 요소는 그대로라 영상이 끊기지 않는다
  const overlay = full && place === 'tile';
  useLayoutEffect(() => { if (overlay) fig.current?.showPopover?.(); }, [overlay]);
  const click = useClickOrDouble(full ? undefined : onBig, toggleFull);

  // Esc: 메뉴가 열려 있으면 메뉴를, 아니면 전체화면을 끝낸다
  const esc = useRef<() => boolean>(() => false);
  esc.current = () => {
    if (menu) { setMenu(null); return true; }
    if (full) { toggleFull(); return true; }
    return false;
  };
  const listen = !!menu || full;
  useEffect(() => {
    const win = fig.current?.ownerDocument.defaultView;
    if (!win || !listen) return;
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape' && esc.current()) { e.preventDefault(); e.stopPropagation(); } };
    win.addEventListener('keydown', on, true);
    return () => win.removeEventListener('keydown', on, true);
  }, [listen]);

  const silent = userMuted || vol.muted || vol.volume === 0;
  const level = silent ? 0 : vol.volume;
  const toggleMute = () => setStreamVolume(share.identity, vol.volume === 0 ? { volume: 100, muted: false } : { muted: !vol.muted });
  const hasSound = share.hasAudio && !share.local;
  const slider = hasSound && <input type="range" min={0} max={200} step={5} value={level} disabled={userMuted} aria-label="공유 소리 음량"
    title={userMuted ? '나에게만 음소거한 사람' : `공유 소리 음량 ${level}%`} onChange={(e) => setStreamVolume(share.identity, { volume: Number(e.target.value), muted: false })} />;
  const items: Item[] = [
    ...(hasSound ? [{ key: 'mute', label: userMuted ? '나에게만 음소거한 사람' : silent ? '공유 소리 켜기' : '공유 소리 끄기', disabled: userMuted, icon: silent ? <VolumeX size={16} /> : <Volume2 size={16} />, run: toggleMute, pressed: silent }] : []),
    ...(onStop && !share.local ? [{ key: 'stop', label: '보기 중지', icon: <EyeOff size={16} />, run: onStop, wide: true }] : []),
    ...(onBig && !full ? [{ key: 'big', label: big ? '작게 보기' : '크게 보기', icon: big ? <Minimize2 size={16} /> : <Maximize2 size={16} />, run: onBig, wide: true }] : []),
    ...(onToggleTop && !full ? [{ key: 'top', label: onTop ? '항상 위 끄기' : '항상 위에 두기', icon: onTop ? <PinOff size={16} /> : <Pin size={16} />, run: onToggleTop, pressed: !!onTop }] : []),
    ...(onPopout && !full ? [{ key: 'popout', label: '팝업창으로 빼기', icon: <PictureInPicture2 size={16} />, run: onPopout }] : []),
    ...(onDock ? [{ key: 'dock', label: '원래 자리로 되돌리기', icon: <Undo2 size={16} />, run: onDock }] : []),
    { key: 'full', label: full ? '전체화면 끝내기' : '전체화면', icon: full ? <Minimize size={16} /> : <Maximize size={16} />, run: toggleFull },
  ];
  const onControls = (e: ReactMouseEvent) => !!(e.target as Element).closest('.voice-player-bar button, .voice-player-bar input, .voice-menu');
  const shown = active || !!menu;
  return <figure ref={fig} popover={overlay ? 'manual' : undefined} className={`voice-player ${place}${big ? ' big' : ''}${full ? ' full' : ''}${shown ? ' active' : ''}`} aria-label={label}
    title={full ? undefined : '두 번 누르면 전체화면'}
    onMouseMove={wake} onMouseLeave={sleep} onFocus={wake}
    onClick={(e) => { if (!onControls(e)) click.onClick(e); }} onDoubleClick={(e) => { if (!onControls(e)) click.onDoubleClick(); }}
    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!onControls(e)) setMenu({ x: e.clientX, y: e.clientY }); }}>
    <Video share={share} />
    <figcaption className="voice-player-bar">
      <span className="voice-player-name"><span>{label}</span>{share.hasAudio && <Volume2 size={12} aria-label="소리 포함" />}</span>
      <span className="voice-player-tools">
        {items.map((i) => <span key={i.key} className={`voice-player-item${i.wide ? ' wide' : ''}`}>
          <IconButton label={i.label} aria-pressed={i.pressed} disabled={i.disabled} onClick={i.run}>{i.icon}</IconButton>
          {i.key === 'mute' && slider}
        </span>)}
      </span>
    </figcaption>
    {menu && <ShareMenu at={menu} items={items} onClose={() => setMenu(null)} volume={slider && <label><span>공유 소리</span>{slider}<output>{level}%</output></label>} />}
  </figure>;
}
