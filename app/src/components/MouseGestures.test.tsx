import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MouseGestureListener } from './MouseGestures';
import { getInputPrefs, resetInputPrefs, saveInputPrefs } from '../lib/inputPrefs';

const handlers = () => ({ back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), palette: vi.fn(), home: vi.fn() });
const frame = () => act(() => new Promise((r) => setTimeout(r, 20)));

function drag(target: Element, path: [number, number][]) {
  fireEvent.mouseDown(target, { button: 2, buttons: 2, clientX: path[0][0], clientY: path[0][1] });
  for (const [x, y] of path.slice(1)) fireEvent.mouseMove(target, { buttons: 2, clientX: x, clientY: y });
}
function release(target: Element, [x, y]: [number, number]) {
  fireEvent.mouseUp(target, { button: 2, clientX: x, clientY: y });
  // Windows는 mouseup 뒤에 contextmenu가 온다. 막혔으면 false
  return fireEvent.contextMenu(target, { button: 2, clientX: x, clientY: y });
}

beforeEach(() => resetInputPrefs());
afterEach(() => { cleanup(); resetInputPrefs(); });

describe('마우스 제스처 (오른쪽 버튼 끌기)', () => {
  it('← 끌면 뒤로, → 끌면 앞으로, 제스처 뒤에는 오른쪽 클릭 메뉴를 막는다', async () => {
    const h = handlers();
    render(<><MouseGestureListener {...h} /><p>본문</p></>);
    const p = screen.getByText('본문');
    drag(p, [[300, 200], [260, 202], [200, 205]]);
    await frame();
    expect(screen.getByText('← 뒤로')).toBeTruthy();
    expect(release(p, [200, 205])).toBe(false);
    expect(h.back).toHaveBeenCalledOnce();
    expect(screen.queryByText('← 뒤로')).toBeNull();
    drag(p, [[100, 200], [160, 200]]);
    release(p, [160, 200]);
    expect(h.forward).toHaveBeenCalledOnce();
  });

  it('그냥 오른쪽 클릭은 메뉴가 그대로 뜨고 아무 동작도 하지 않는다', () => {
    const h = handlers();
    render(<><MouseGestureListener {...h} /><p>본문</p></>);
    const p = screen.getByText('본문');
    drag(p, [[100, 100], [104, 103]]);
    expect(release(p, [104, 103])).toBe(true);
    expect(Object.values(h).every((f) => f.mock.calls.length === 0)).toBe(true);
  });

  it('↓→는 열린 대화상자를 닫고, 설정에서 바꾼 동작을 따른다', async () => {
    const h = handlers();
    const onCancel = vi.fn();
    render(<><MouseGestureListener {...h} /><dialog open onCancel={onCancel}>창</dialog><p>본문</p></>);
    const p = screen.getByText('본문');
    drag(p, [[100, 100], [100, 160], [160, 162]]);
    release(p, [160, 162]);
    expect(onCancel).toHaveBeenCalledOnce();
    saveInputPrefs({ ...getInputPrefs(), gestureMap: { ...getInputPrefs().gestureMap, DR: 'home', L: 'none' } });
    drag(p, [[100, 100], [100, 160], [160, 162]]);
    release(p, [160, 162]);
    expect(h.home).toHaveBeenCalledOnce();
    drag(p, [[300, 100], [200, 100]]);
    expect(release(p, [200, 100])).toBe(false); // 동작이 없어도 제스처였으면 메뉴는 막는다
    expect(h.back).not.toHaveBeenCalled();
  });

  it('캔버스 위와 제스처를 끈 경우에는 동작하지 않는다', () => {
    const h = handlers();
    render(<><MouseGestureListener {...h} /><div className="excalidraw"><p>캔버스</p></div><p>본문</p></>);
    const canvas = screen.getByText('캔버스');
    drag(canvas, [[300, 200], [200, 200]]);
    expect(release(canvas, [200, 200])).toBe(true);
    saveInputPrefs({ ...getInputPrefs(), gestures: false });
    const p = screen.getByText('본문');
    drag(p, [[300, 200], [200, 200]]);
    expect(release(p, [200, 200])).toBe(true);
    expect(h.back).not.toHaveBeenCalled();
  });

  it('최소 이동 거리를 늘리면 짧은 끌기는 오른쪽 클릭으로 본다', () => {
    const h = handlers();
    saveInputPrefs({ ...getInputPrefs(), gestureMinDistance: 100 });
    render(<><MouseGestureListener {...h} /><p>본문</p></>);
    const p = screen.getByText('본문');
    drag(p, [[300, 200], [240, 200]]);
    expect(release(p, [240, 200])).toBe(true);
    expect(h.back).not.toHaveBeenCalled();
  });
});
