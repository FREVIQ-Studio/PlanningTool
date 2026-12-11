// 화면 공유 보기: 작은 칸 여러 개 → 누르면 크게 보기, 두 번 누르면 전체 화면, 팝아웃은 따로 뜬 창.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Maximize2, Minimize2, Volume2 } from 'lucide-react';
import { IconButton } from '../components/ui/index';
import type { ScreenShare } from '../chat/voice';
import './voice.css';

function Video({ share, className }: { share: ScreenShare; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    share.attach(el);
    return () => share.detach(el);
  }, [share]);
  // 소리는 음성 쪽(사람별 음량)이 낸다. 영상만 보인다
  return <video ref={ref} className={className} autoPlay playsInline muted />;
}

/** 팝아웃 창(같은 앱 안 새 창). 창을 못 열면 화면 속 화면(PiP)으로 */
function usePopout(onClosed: () => void) {
  const [win, setWin] = useState<Window | null>(null);
  useEffect(() => {
    if (!win) return;
    const t = setInterval(() => { if (win.closed) { setWin(null); onClosed(); } }, 500);
    const unload = () => win.close();
    window.addEventListener('beforeunload', unload);
    return () => { clearInterval(t); window.removeEventListener('beforeunload', unload); };
  }, [win, onClosed]);
  const open = (title: string): boolean => {
    const w = window.open('', `folio-screen-${Date.now()}`, 'width=1100,height=680,resizable=yes');
    if (!w) return false;
    w.document.title = title;
    const st = w.document.createElement('style');
    st.textContent = 'html,body{margin:0;height:100%;background:#000}video{width:100%;height:100%;object-fit:contain;display:block}';
    w.document.head.appendChild(st);
    setWin(w);
    return true;
  };
  const close = () => { win?.close(); setWin(null); };
  return { win, open, close };
}

function PopoutVideo({ share, win }: { share: ScreenShare; win: Window }) {
  return createPortal(<Video share={share} />, win.document.body);
}

export function ScreenShareView({ screens, nameOf }: { screens: ScreenShare[]; nameOf: (identity: string) => string }) {
  const [focus, setFocus] = useState<string | null>(null);
  const [popped, setPopped] = useState<string | null>(null);
  const pop = usePopout(() => setPopped(null));
  const big = screens.find((s) => s.id === focus) ?? null;
  const out = screens.find((s) => s.id === popped) ?? null;
  useEffect(() => { if (popped && !out) pop.close(); }, [popped, out]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!screens.length) return null;
  const label = (s: ScreenShare) => `${nameOf(s.identity)}${s.local ? ' (내 화면)' : ''}의 화면`;
  const fullscreen = (el: HTMLElement | null) => { void el?.querySelector('video')?.requestFullscreen?.().catch(() => {}); };
  const popout = (s: ScreenShare, tile: HTMLElement | null) => {
    if (pop.open(label(s))) { setPopped(s.id); return; }
    const v = tile?.querySelector('video') as (HTMLVideoElement & { requestPictureInPicture?(): Promise<unknown> }) | null;
    void v?.requestPictureInPicture?.().catch(() => fullscreen(tile));
  };
  const tile = (s: ScreenShare, isBig: boolean) => <figure key={s.id} className={`voice-screen${isBig ? ' big' : ''}`} aria-label={label(s)}
    onClick={() => setFocus(isBig ? null : s.id)} onDoubleClick={(e) => fullscreen(e.currentTarget)}>
    {popped === s.id ? <div className="voice-screen-away">팝아웃 창에서 보는 중</div> : <Video share={s} />}
    <figcaption>
      <span>{label(s)}{s.hasAudio && <Volume2 size={12} aria-label="소리 포함" />}</span>
      <span className="voice-screen-tools" onClick={(e) => e.stopPropagation()}>
        <IconButton label={isBig ? '작게 보기' : '크게 보기'} onClick={() => setFocus(isBig ? null : s.id)}>{isBig ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</IconButton>
        <IconButton label="팝아웃" onClick={(e) => popout(s, (e.currentTarget as HTMLElement).closest('figure'))}><ExternalLink size={14} /></IconButton>
      </span>
    </figcaption>
  </figure>;
  return <div className={`voice-screens${big ? ' focused' : ''}`}>
    {big ? tile(big, true) : screens.map((s) => tile(s, false))}
    {big && screens.length > 1 && <div className="voice-screens-strip">{screens.filter((s) => s !== big).map((s) => tile(s, false))}</div>}
    {out && pop.win && <PopoutVideo share={out} win={pop.win} />}
  </div>;
}
