// 앱 안 뒤로/앞으로: 상단 버튼, 마우스 뒤로·앞으로 버튼, Alt+←/→, 터치패드 두 손가락 좌우 스와이프.
// 저장하지 않은 편집이 있으면 편집 화면의 useBlocker가 이동 전에 경고한다(뒤로·앞으로도 같은 경고를 탄다).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { IconButton } from './ui/index';
import {
  canScrollHorizontally, historyIndex, HistoryCursor, isEditingContext, mouseButtonDirection, SwipeTracker,
  type NavDirection,
} from '../lib/navGestures';
import { comboShort, getInputPrefs, matchesCombo, useInputPrefs } from '../lib/inputPrefs';

export function useNavHistory() {
  const location = useLocation();
  const type = useNavigationType();
  const nav = useNavigate();
  const cursor = useRef(new HistoryCursor());
  const [state, setState] = useState({ canBack: false, canForward: false });
  useEffect(() => {
    cursor.current.update(historyIndex(window.history.state), type);
    setState({ canBack: cursor.current.canBack, canForward: cursor.current.canForward });
  }, [location.key, type]);
  const go = useCallback((direction: NavDirection) => {
    if (direction === 'back' ? cursor.current.canBack : cursor.current.canForward) void nav(direction === 'back' ? -1 : 1);
  }, [nav]);
  return { ...state, go };
}

export function NavButtons({ canBack, canForward, go }: ReturnType<typeof useNavHistory>) {
  const prefs = useInputPrefs();
  const hint = (a: 'back' | 'forward') => prefs.keysEnabled[a] && prefs.keys[a][0] ? ` (${comboShort(prefs.keys[a][0])})` : '';
  return <div className="shell-nav-buttons" role="group" aria-label="화면 이동">
    <IconButton label={`뒤로${hint('back')}`} disabled={!canBack} onClick={() => go('back')}><ArrowLeft size={17} /></IconButton>
    <IconButton label={`앞으로${hint('forward')}`} disabled={!canForward} onClick={() => go('forward')}><ArrowRight size={17} /></IconButton>
  </div>;
}

// 전역 입력을 듣는다. 화면에는 스와이프 진행 표시만 그린다.
export function NavGestureListener({ go }: { go: (direction: NavDirection) => void }) {
  const [hint, setHint] = useState<{ direction: NavDirection; progress: number } | null>(null);
  const goRef = useRef(go);
  goRef.current = go;

  useEffect(() => {
    const swipe = new SwipeTracker();
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const hideSoon = () => { clearTimeout(hideTimer); hideTimer = setTimeout(() => setHint(null), 250); };

    // 마우스 뒤로·앞으로: WebView 기본 동작(페이지 기록 이동)을 막고 앱 기록으로 옮긴다.
    // 마우스 버튼을 끈 경우에도 WebView 기본 기록 이동은 막는다(앱 기록과 어긋나지 않게).
    const onMouseDown = (event: MouseEvent) => { if (mouseButtonDirection(event.button)) event.preventDefault(); };
    const onMouseUp = (event: MouseEvent) => {
      const direction = mouseButtonDirection(event.button);
      if (!direction) return;
      event.preventDefault();
      if (getInputPrefs().mouseButtons) goRef.current(direction);
    };
    const onAuxClick = (event: MouseEvent) => { if (mouseButtonDirection(event.button)) event.preventDefault(); };

    const onKeyDown = (event: KeyboardEvent) => {
      const p = getInputPrefs();
      const direction: NavDirection | null = p.keysEnabled.back && matchesCombo(event, p.keys.back) ? 'back'
        : p.keysEnabled.forward && matchesCombo(event, p.keys.forward) ? 'forward' : null;
      // 다른 화면 요소가 이미 처리한 키는 건드리지 않는다.
      if (!direction || event.defaultPrevented) return;
      // 편집 중에는 이동하지 않는다. WebView 기본 뒤로 가기도 막아 편집 화면을 지킨다.
      event.preventDefault();
      if (event.repeat || isEditingContext(event.target)) return;
      goRef.current(direction);
    };

    const onWheel = (event: WheelEvent) => {
      const p = getInputPrefs();
      if (!p.swipe) { swipe.reset(); return; }
      if (event.deltaX === 0 && !event.ctrlKey) {
        swipe.push({ deltaX: 0, deltaY: event.deltaY, deltaMode: event.deltaMode, timeStamp: event.timeStamp });
        return;
      }
      if (isEditingContext(event.target) || canScrollHorizontally(event.target, event.deltaX)
        || document.querySelector('dialog[open], .modal-back')) {
        swipe.reset();
        return;
      }
      const result = swipe.push({ deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode, ctrlKey: event.ctrlKey, timeStamp: event.timeStamp }, p.swipeThreshold);
      if (result.direction) {
        setHint({ direction: result.direction, progress: 1 });
        hideSoon();
        goRef.current(result.direction);
      } else if (result.candidate && result.progress > 0.25) {
        setHint({ direction: result.candidate, progress: result.progress });
        hideSoon();
      }
    };

    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('auxclick', onAuxClick);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      clearTimeout(hideTimer);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('auxclick', onAuxClick);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
    };
  }, []);

  if (!hint) return null;
  return <div className={`shell-swipe-hint shell-swipe-${hint.direction}`} aria-hidden="true"
    style={{ opacity: 0.25 + hint.progress * 0.75 }}>
    {hint.direction === 'back' ? <ArrowLeft size={22} /> : <ArrowRight size={22} />}
  </div>;
}
