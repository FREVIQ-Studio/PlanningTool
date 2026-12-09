// v0.3.4 마우스 제스처: 오른쪽 버튼을 누른 채 끌어 그리면 설정한 동작을 실행한다(크롬 마우스 제스처 확장과 같은 방식).
// 그리는 동안 궤적과 인식된 동작 이름을 보여 준다. 제스처로 인식되면 오른쪽 클릭 메뉴를 막고, 그냥 오른쪽 클릭이면 그대로 둔다.
// 캔버스(Excalidraw)는 오른쪽 버튼을 직접 쓰므로 제외한다.
import { useEffect, useRef, useState } from 'react';
import {
  GESTURE_ACTION_LABEL, getInputPrefs, patternLabel, type GestureAction, type GesturePattern,
} from '../lib/inputPrefs';
import { GestureRecognizer, gestureBlocked, scrollableAncestor } from '../lib/mouseGestures';

export interface GestureHandlers {
  back(): void;
  forward(): void;
  refresh(): void;
  palette(): void;
  home(): void;
}

export function resolveGesture(pattern: string): GestureAction | null {
  if (!pattern) return null;
  const action = getInputPrefs().gestureMap[pattern as GesturePattern];
  return action && action !== 'none' ? action : null;
}

// 열린 대화상자 → 열린 메뉴·팝업(Esc 처리기) 순서로 닫는다. 닫을 것이 없으면 false.
export function closeTopmost(): boolean {
  const dialogs = [...document.querySelectorAll('dialog[open]')];
  const dialog = dialogs[dialogs.length - 1];
  if (dialog) {
    const cancel = new Event('cancel', { cancelable: true });
    if (dialog.dispatchEvent(cancel)) (dialog as HTMLDialogElement).close?.();
    return true;
  }
  if (document.querySelector('details.ui-menu[open], .modal-back, .a-notification-popover, .v3-mention-pop')) {
    const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return true;
  }
  return false;
}

function scrollTo(start: EventTarget | null, where: 'top' | 'bottom') {
  const el = scrollableAncestor(start) ?? document.querySelector<HTMLElement>('main.content') ?? document.scrollingElement as HTMLElement | null;
  if (!el) return;
  el.scrollTo({ top: where === 'top' ? 0 : el.scrollHeight, behavior: 'smooth' });
}

export function runGesture(action: GestureAction, handlers: GestureHandlers, start: EventTarget | null) {
  switch (action) {
    case 'back': handlers.back(); break;
    case 'forward': handlers.forward(); break;
    case 'refresh': handlers.refresh(); break;
    case 'palette': handlers.palette(); break;
    case 'home': handlers.home(); break;
    case 'top': scrollTo(start, 'top'); break;
    case 'bottom': scrollTo(start, 'bottom'); break;
    case 'close': closeTopmost(); break;
    default: break;
  }
}

interface Trail { points: string; label: string; x: number; y: number }

export function MouseGestureListener(handlers: GestureHandlers) {
  const ref = useRef(handlers);
  ref.current = handlers;
  const [trail, setTrail] = useState<Trail | null>(null);

  useEffect(() => {
    let rec: GestureRecognizer | null = null;
    let start: EventTarget | null = null;
    let suppressMenu = false;
    let frame = 0;

    const draw = () => {
      frame = 0;
      if (!rec || !rec.isGesture || !getInputPrefs().gestureTrail) return;
      const p = rec.pattern;
      const action = resolveGesture(p);
      const last = rec.points[rec.points.length - 1];
      setTrail({
        points: rec.points.map((pt) => `${pt.x},${pt.y}`).join(' '),
        label: p ? `${patternLabel(p)} ${action ? GESTURE_ACTION_LABEL[action] : '(설정 없음)'}` : '인식할 수 없는 모양',
        x: last.x, y: last.y,
      });
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 2) return;
      const prefs = getInputPrefs();
      if (!prefs.gestures || gestureBlocked(event.target)) return;
      rec = new GestureRecognizer(event.clientX, event.clientY, prefs.gestureMinDistance);
      start = event.target;
      suppressMenu = false;
    };
    const onMouseMove = (event: MouseEvent) => {
      if (!rec) return;
      if ((event.buttons & 2) === 0) { rec = null; setTrail(null); return; }
      rec.move(event.clientX, event.clientY);
      if (rec.isGesture && !frame) frame = requestAnimationFrame(draw);
    };
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 2 || !rec) return;
      const done = rec;
      rec = null;
      setTrail(null);
      if (!done.isGesture) return; // 그냥 오른쪽 클릭: 기본 메뉴 그대로
      suppressMenu = true;
      // 일부 환경은 contextmenu가 mouseup 전에 오거나 오지 않는다. 다음 틱에 풀어 다음 오른쪽 클릭은 정상으로 둔다.
      setTimeout(() => { suppressMenu = false; }, 300);
      const action = resolveGesture(done.pattern);
      if (action) runGesture(action, ref.current, start);
    };
    const onContextMenu = (event: MouseEvent) => {
      if (suppressMenu || rec?.isGesture) { event.preventDefault(); event.stopPropagation(); suppressMenu = false; }
    };
    const onBlur = () => { rec = null; setTrail(null); };

    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mousemove', onMouseMove, true);
    window.addEventListener('mouseup', onMouseUp, true);
    window.addEventListener('contextmenu', onContextMenu, true);
    window.addEventListener('blur', onBlur);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mousemove', onMouseMove, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('contextmenu', onContextMenu, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  if (!trail) return null;
  return <div className="shell-gesture-layer" aria-hidden="true">
    <svg width="100%" height="100%"><polyline points={trail.points} /></svg>
    <span className="shell-gesture-label" style={{ left: trail.x + 14, top: trail.y + 14 }}>{trail.label}</span>
  </div>;
}
