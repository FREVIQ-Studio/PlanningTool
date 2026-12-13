// 통화 화면의 화면 공유 보기: 작은 칸 여러 개. 누르면 크게(나머지는 아래 작게), 두 번 누르면 전체화면, 팝업창으로 빼기.
// ScreenPopouts는 팝업창 안을 그린다(CallHost에 하나).
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, Undo2 } from 'lucide-react';
import { Button } from '../components/ui/index';
import type { ScreenShare, VoiceClient } from '../chat/voice';
import { ScreenPlayer } from './ScreenPlayer';
import { closeAllPopouts, closePopout, openPopout, setMainFull, setPopoutFull, setPopoutOnTop, useMainFull, usePopouts } from './screenPopout';
import './voice.css';

type Watch = Pick<VoiceClient, 'setWatching'>;

export const shareLabel = (s: ScreenShare, nameOf: (identity: string) => string) => `${nameOf(s.identity)}${s.local ? ' (내 화면)' : ''}의 화면`;

export function ScreenShareView({ screens, nameOf, voice, onError }: {
  screens: ScreenShare[]; nameOf: (identity: string) => string; voice: Watch; onError: (text: string) => void;
}) {
  const [focus, setFocus] = useState<string | null>(null);
  const out = usePopouts();
  const full = useMainFull();
  const big = screens.find((s) => s.id === focus) ?? null;
  // 보던 공유가 끝나거나 이 화면을 떠나거나 창을 트레이로 숨기면 전체화면도 끝난다
  const fullGone = full !== null && !screens.some((s) => s.id === full && !s.stopped);
  useEffect(() => { if (fullGone) setMainFull(null); }, [fullGone]);
  useEffect(() => {
    const hidden = () => { if (document.hidden) setMainFull(null); };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); setMainFull(null); };
  }, []);
  if (!screens.length) return null;

  const tile = (s: ScreenShare) => {
    const label = shareLabel(s, nameOf);
    const isBig = s === big;
    if (s.stopped || out.some((p) => p.id === s.id)) {
      return <figure key={s.id} className={`voice-player tile away${isBig ? ' big' : ''}`} aria-label={label}>
        <span>{label}</span>
        {s.stopped
          ? <Button onClick={() => voice.setWatching(s.id, true)}><Eye size={14} /> 다시 보기</Button>
          : <><span className="voice-player-note">팝업창에서 보는 중</span><Button onClick={() => closePopout(s.id)}><Undo2 size={14} /> 원래 자리로 되돌리기</Button></>}
      </figure>;
    }
    return <ScreenPlayer key={s.id} share={s} label={label} place="tile" big={isBig}
      full={full === s.id} onFull={(on) => setMainFull(on ? s.id : null)}
      onBig={() => setFocus(isBig ? null : s.id)}
      onPopout={() => { if (!openPopout(s.id, label, 'main')) onError('팝업창을 열지 못했습니다.'); }}
      onStop={() => voice.setWatching(s.id, false)} />;
  };
  return <div className={`voice-screens${big ? ' focused' : ''}`}>
    {big && tile(big)}
    {screens.length > (big ? 1 : 0) && <div className={big ? 'voice-screens-strip' : 'voice-screens-grid'}>{screens.filter((s) => s !== big).map(tile)}</div>}
  </div>;
}

/** 열린 팝업창들. 공유가 끝나거나 보기를 중지하거나 통화에서 나가면 창을 닫는다 */
export function ScreenPopouts({ screens, nameOf, voice }: { screens: ScreenShare[]; nameOf: (identity: string) => string; voice: Watch }) {
  const out = usePopouts();
  const live = useCallback((id: string) => screens.find((s) => s.id === id && !s.stopped), [screens]);
  useEffect(() => { for (const p of out) if (!live(p.id)) closePopout(p.id); }, [out, live]);
  useEffect(() => {
    window.addEventListener('pagehide', closeAllPopouts);
    return () => { window.removeEventListener('pagehide', closeAllPopouts); closeAllPopouts(); };
  }, []);
  return <>{out.map((p) => {
    const s = live(p.id);
    if (!s || p.win.closed) return null;
    return createPortal(<ScreenPlayer share={s} label={shareLabel(s, nameOf)} place="popout" full={p.full} onTop={p.onTop}
      onFull={(on) => setPopoutFull(p.id, on)}
      onToggleTop={() => setPopoutOnTop(p.id, !p.onTop)}
      onDock={() => closePopout(p.id)}
      onStop={() => voice.setWatching(p.id, false)} />, p.win.document.body, p.token);
  })}</>;
}
