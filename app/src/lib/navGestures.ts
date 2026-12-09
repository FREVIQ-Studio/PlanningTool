// 앱 안 화면 이동(뒤로/앞으로) 제스처의 판정 로직. DOM 이벤트 연결은 components/NavGestures.tsx가 한다.

// 편집 중으로 보는 위치: 입력칸, 블록 편집기(contenteditable), 캔버스(Excalidraw).
// 여기서는 Alt+←/→와 터치패드 스와이프로 화면을 옮기지 않는다.
const EDITING_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .excalidraw, [data-nav-gestures="off"]';

export function isEditingElement(el: Element | null | undefined): boolean {
  if (!el || !(el instanceof Element)) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return !!el.closest(EDITING_SELECTOR);
}

// 포커스가 편집 위치에 있거나 이벤트 대상이 편집 위치 안이면 편집 중이다.
export function isEditingContext(target: EventTarget | null, active: Element | null = document.activeElement): boolean {
  return isEditingElement(active) || (target instanceof Element && isEditingElement(target));
}

export type NavDirection = 'back' | 'forward';

// 마우스 뒤로(XButton1 = button 3)·앞으로(XButton2 = button 4)
export function mouseButtonDirection(button: number): NavDirection | null {
  return button === 3 ? 'back' : button === 4 ? 'forward' : null;
}

// Alt+← / Alt+→ (다른 수정 키가 같이 눌리면 무시)
export function keyDirection(event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>): NavDirection | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  return event.key === 'ArrowLeft' ? 'back' : event.key === 'ArrowRight' ? 'forward' : null;
}

// 이벤트 대상부터 위로 올라가며 가로로 더 스크롤할 수 있는 요소가 있는지 본다(표·보드 가로 스크롤 우선).
export function canScrollHorizontally(target: EventTarget | null, deltaX: number): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== document.body && el !== document.documentElement) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1) {
      const overflow = getComputedStyle(el).overflowX;
      if (overflow === 'auto' || overflow === 'scroll') {
        if (deltaX < 0 && el.scrollLeft > 0) return true;
        if (deltaX > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

// ── 터치패드 두 손가락 좌우 스와이프 ─────────────────────────
// 가로 휠 이동량을 한 제스처(휠 사이 간격 < GAP_MS) 동안 모은다.
// 가로가 세로보다 확실히 크고(RATIO배) THRESHOLD를 넘으면 한 번만 이동한다.
// 이동 뒤에는 손가락을 떼고 관성 휠이 멈출 때까지(GAP_MS 동안 휠 없음) 다시 이동하지 않는다.
export const SWIPE = { THRESHOLD: 160, RATIO: 2, GAP_MS: 220 } as const;

export interface WheelSample { deltaX: number; deltaY: number; deltaMode?: number; ctrlKey?: boolean; timeStamp: number }

export class SwipeTracker {
  private dx = 0;
  private dy = 0;
  private last = -Infinity;
  private fired = false;

  reset() { this.dx = 0; this.dy = 0; this.fired = false; }

  // 진행률(0~1, 방향 표시용)과 이동 방향(넘었을 때 한 번)을 돌려준다.
  push(sample: WheelSample, threshold: number = SWIPE.THRESHOLD): { progress: number; direction: NavDirection | null; candidate: NavDirection | null } {
    if (sample.timeStamp - this.last > SWIPE.GAP_MS) this.reset();
    this.last = sample.timeStamp;
    // 핀치 확대(ctrl+휠)와 줄·페이지 단위 휠(일반 마우스 휠)은 스와이프가 아니다.
    if (sample.ctrlKey || (sample.deltaMode ?? 0) !== 0) { this.reset(); this.fired = true; return { progress: 0, direction: null, candidate: null }; }
    this.dx += sample.deltaX;
    this.dy += Math.abs(sample.deltaY);
    if (this.fired) return { progress: 0, direction: null, candidate: null };
    const horizontal = Math.abs(this.dx) > this.dy * SWIPE.RATIO;
    if (!horizontal) return { progress: 0, direction: null, candidate: null };
    // 손가락을 오른쪽으로 밀면(내용이 왼쪽으로 → deltaX 음수) 뒤로, 왼쪽으로 밀면 앞으로. 브라우저와 같다.
    const candidate: NavDirection = this.dx < 0 ? 'back' : 'forward';
    const progress = Math.min(1, Math.abs(this.dx) / threshold);
    if (progress >= 1) {
      this.fired = true;
      return { progress: 1, direction: candidate, candidate };
    }
    return { progress, direction: null, candidate };
  }
}

// ── 이동 기록 위치 ───────────────────────────────────────────
// react-router의 history 상태에는 현재 위치 번호(idx)가 있다. 앞으로 갈 수 있는 끝 번호는 여기서 따로 기억한다.
export class HistoryCursor {
  idx = 0;
  max = 0;
  update(idx: number, type: 'PUSH' | 'REPLACE' | 'POP') {
    this.idx = idx;
    if (type === 'PUSH') this.max = idx;
    else this.max = Math.max(this.max, idx);
  }
  get canBack() { return this.idx > 0; }
  get canForward() { return this.idx < this.max; }
}

export function historyIndex(state: unknown): number {
  const idx = (state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' && Number.isFinite(idx) ? idx : 0;
}
