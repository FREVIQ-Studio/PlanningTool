// v0.3.4 마우스 제스처 인식: 오른쪽 버튼을 누른 채 끈 궤적을 방향 조합(예: "DR" = ↓→)으로 바꾼다.
// DOM 연결은 components/MouseGestures.tsx가 한다.
import type { GestureDir } from './inputPrefs';

export const MAX_STROKES = 4;

export class GestureRecognizer {
  readonly points: { x: number; y: number }[] = [];
  private anchor: { x: number; y: number };
  private dirs: GestureDir[] = [];
  private travelled = 0;

  constructor(x: number, y: number, private minDistance: number) {
    this.anchor = { x, y };
    this.points.push({ x, y });
  }

  // 마지막 꺾인 지점에서 minDistance 이상 한 방향으로 움직이면 방향 하나를 더한다.
  move(x: number, y: number) {
    const last = this.points[this.points.length - 1];
    this.travelled += Math.hypot(x - last.x, y - last.y);
    this.points.push({ x, y });
    if (this.points.length > 2000) this.points.splice(1, 1000);
    const dx = x - this.anchor.x;
    const dy = y - this.anchor.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < this.minDistance) return;
    const dir: GestureDir = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'L' : 'R') : (dy < 0 ? 'U' : 'D');
    if (this.dirs[this.dirs.length - 1] !== dir) this.dirs.push(dir);
    this.anchor = { x, y };
  }

  // 인식된 방향 조합. 너무 길면(지그재그) 무효.
  get pattern(): string {
    return this.dirs.length > MAX_STROKES ? '' : this.dirs.join('');
  }

  // 오른쪽 클릭과 구분: 조금이라도 방향이 잡혔으면 제스처로 본다(메뉴를 막는다).
  get isGesture(): boolean {
    return this.dirs.length > 0;
  }

  get distance() { return this.travelled; }
}

// 세로로 스크롤할 수 있는 가장 가까운 조상. 없으면 null.
export function scrollableAncestor(target: EventTarget | null): HTMLElement | null {
  let el = target instanceof Element ? target : null;
  while (el && el !== document.body && el !== document.documentElement) {
    if (el instanceof HTMLElement && el.scrollHeight > el.clientHeight + 1) {
      const overflow = getComputedStyle(el).overflowY;
      if (overflow === 'auto' || overflow === 'scroll') return el;
    }
    el = el.parentElement;
  }
  return null;
}

// 제스처를 쓰지 않는 영역: 캔버스(Excalidraw)는 오른쪽 버튼을 직접 쓴다.
const GESTURE_OFF = '.excalidraw, [data-mouse-gestures="off"]';
export function gestureBlocked(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(GESTURE_OFF);
}
