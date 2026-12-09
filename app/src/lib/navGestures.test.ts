import { afterEach, describe, expect, it } from 'vitest';
import { canScrollHorizontally, historyIndex, HistoryCursor, isEditingContext, keyDirection, mouseButtonDirection, SWIPE, SwipeTracker } from './navGestures';

afterEach(() => { document.body.innerHTML = ''; });

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });

describe('제스처 판정', () => {
  it('마우스 뒤로·앞으로 버튼', () => {
    expect(mouseButtonDirection(3)).toBe('back');
    expect(mouseButtonDirection(4)).toBe('forward');
    expect(mouseButtonDirection(0)).toBeNull();
    expect(mouseButtonDirection(1)).toBeNull();
  });

  it('Alt+←/→만 이동으로 본다', () => {
    expect(keyDirection(key('ArrowLeft', { altKey: true }))).toBe('back');
    expect(keyDirection(key('ArrowRight', { altKey: true }))).toBe('forward');
    expect(keyDirection(key('ArrowLeft'))).toBeNull();
    expect(keyDirection(key('ArrowLeft', { altKey: true, shiftKey: true }))).toBeNull();
    expect(keyDirection(key('ArrowLeft', { altKey: true, ctrlKey: true }))).toBeNull();
    expect(keyDirection(key('ArrowUp', { altKey: true }))).toBeNull();
  });

  it('입력칸·편집기·캔버스는 편집 중이다', () => {
    document.body.innerHTML = `<input id="i"><div contenteditable="true"><p id="p">본문</p></div>
      <div class="excalidraw"><canvas id="c"></canvas></div><button id="b">버튼</button><textarea id="t"></textarea>`;
    const $ = (id: string) => document.getElementById(id);
    expect(isEditingContext($('i'), document.body)).toBe(true);
    expect(isEditingContext($('p'), document.body)).toBe(true);
    expect(isEditingContext($('c'), document.body)).toBe(true);
    expect(isEditingContext($('b'), document.body)).toBe(false);
    expect(isEditingContext($('b'), $('t'))).toBe(true);
  });

  it('가로로 더 스크롤할 수 있으면 스와이프보다 스크롤이 먼저다', () => {
    document.body.innerHTML = '<div id="wrap" style="overflow-x:auto"><span id="cell">표</span></div>';
    const wrap = document.getElementById('wrap')!;
    Object.defineProperty(wrap, 'scrollWidth', { value: 800 });
    Object.defineProperty(wrap, 'clientWidth', { value: 300 });
    wrap.scrollLeft = 0;
    const cell = document.getElementById('cell');
    expect(canScrollHorizontally(cell, 40)).toBe(true);
    expect(canScrollHorizontally(cell, -40)).toBe(false);
  });
});

describe('터치패드 스와이프', () => {
  it('가로 이동량이 임계값을 넘으면 한 번만 이동한다', () => {
    const s = new SwipeTracker();
    let t = 0;
    const results = Array.from({ length: 12 }, () => s.push({ deltaX: -30, deltaY: 2, timeStamp: (t += 16) }));
    expect(results.filter((r) => r.direction).map((r) => r.direction)).toEqual(['back']);
    expect(results.findIndex((r) => r.direction)).toBe(Math.ceil(SWIPE.THRESHOLD / 30) - 1);
  });

  it('왼쪽으로 밀면 앞으로', () => {
    const s = new SwipeTracker();
    let t = 0;
    const hit = Array.from({ length: 10 }, () => s.push({ deltaX: 40, deltaY: 0, timeStamp: (t += 16) })).find((r) => r.direction);
    expect(hit?.direction).toBe('forward');
  });

  it('세로 스크롤이 섞인 대각선 움직임은 무시한다', () => {
    const s = new SwipeTracker();
    let t = 0;
    const any = Array.from({ length: 20 }, () => s.push({ deltaX: -30, deltaY: 25, timeStamp: (t += 16) })).some((r) => r.direction);
    expect(any).toBe(false);
  });

  it('짧게 끊긴 작은 움직임은 쌓이지 않는다', () => {
    const s = new SwipeTracker();
    let t = 0;
    const any = Array.from({ length: 10 }, () => s.push({ deltaX: -40, deltaY: 0, timeStamp: (t += SWIPE.GAP_MS + 50) })).some((r) => r.direction);
    expect(any).toBe(false);
  });

  it('관성 휠이 이어지는 동안 다시 이동하지 않고, 멈춘 뒤에는 다시 이동한다', () => {
    const s = new SwipeTracker();
    let t = 0;
    const first = Array.from({ length: 30 }, () => s.push({ deltaX: -30, deltaY: 0, timeStamp: (t += 16) })).filter((r) => r.direction);
    expect(first).toHaveLength(1);
    t += SWIPE.GAP_MS + 100;
    const second = Array.from({ length: 10 }, () => s.push({ deltaX: -30, deltaY: 0, timeStamp: (t += 16) })).filter((r) => r.direction);
    expect(second).toHaveLength(1);
  });

  it('핀치 확대와 마우스 휠(줄 단위)은 스와이프가 아니다', () => {
    const s = new SwipeTracker();
    let t = 0;
    expect(Array.from({ length: 10 }, () => s.push({ deltaX: -50, deltaY: 0, ctrlKey: true, timeStamp: (t += 16) })).some((r) => r.direction)).toBe(false);
    const w = new SwipeTracker();
    expect(Array.from({ length: 10 }, () => w.push({ deltaX: -50, deltaY: 0, deltaMode: 1, timeStamp: (t += 16) })).some((r) => r.direction)).toBe(false);
  });
});

describe('이동 기록 위치', () => {
  it('뒤로·앞으로 가능 여부', () => {
    const c = new HistoryCursor();
    c.update(0, 'POP');
    expect([c.canBack, c.canForward]).toEqual([false, false]);
    c.update(1, 'PUSH'); c.update(2, 'PUSH');
    expect([c.canBack, c.canForward]).toEqual([true, false]);
    c.update(1, 'POP');
    expect([c.canBack, c.canForward]).toEqual([true, true]);
    c.update(1, 'REPLACE');
    expect(c.canForward).toBe(true);
    c.update(2, 'PUSH');
    expect(c.canForward).toBe(false);
  });
  it('history 상태의 idx', () => {
    expect(historyIndex({ idx: 3 })).toBe(3);
    expect(historyIndex(null)).toBe(0);
    expect(historyIndex({ idx: 'x' })).toBe(0);
  });
});
