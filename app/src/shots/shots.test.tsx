import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { arrowPolygon, markSize, marksNote, moveMark, numberOf, type Mark } from './marks';
import * as marksModule from './marks';
import { addShots, canMark, keepUploaded, uploadShots, type Shot } from './shots';
import { ShotTray } from './ShotTray';

const png = (name = 'bug.png') => new File(['x'], name, { type: 'image/png' });
const num = (id: string, note = ''): Mark => ({ id, kind: 'number', x: 10, y: 10, note });
const arrow: Mark = { id: 'a', kind: 'arrow', x1: 0, y1: 0, x2: 100, y2: 0 };

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('표시 계산', () => {
  it('번호는 찍은 순서이고 화살표는 세지 않는다', () => {
    const marks = [num('1'), arrow, num('2')];
    expect(numberOf(marks, '2')).toBe(2);
    expect(numberOf(marks.slice(1), '2')).toBe(1);
  });
  it('설명이 있는 번호만 글로 만든다', () => {
    expect(marksNote([num('1'), arrow, num('2', ' 왼쪽 돌\n뒤 경계선 ')])).toBe('- 2번: 왼쪽 돌 뒤 경계선');
    expect(marksNote([arrow])).toBe('');
  });
  it('화살표 끝은 끌어 놓은 자리다', () => {
    const p = arrowPolygon(arrow as never, markSize(1920, 1080));
    expect(p).toHaveLength(7);
    expect(p[3]).toEqual([100, 0]);
  });
  it('옮겨도 원래 표시는 바뀌지 않는다', () => {
    expect(moveMark(arrow, 5, 7)).toMatchObject({ x1: 5, y1: 7, x2: 105, y2: 7 });
    expect(arrow).toMatchObject({ x1: 0, y1: 0 });
  });
});

describe('올리기 전 첨부', () => {
  it('최대 5장이고 GIF·HTML은 표시하지 않는다', () => {
    expect(addShots([], Array.from({ length: 7 }, () => png()))).toHaveLength(5);
    expect(canMark(png())).toBe(true);
    expect(canMark(new File(['x'], 'a.gif', { type: 'image/gif' }))).toBe(false);
    expect(canMark(new File(['x'], 'a.html', { type: 'text/html' }))).toBe(false);
  });
  it('표시가 없으면 원본을, 있으면 사본을 올리고 번호 설명을 붙인다', async () => {
    const copy = png('bug-표시.png');
    vi.spyOn(marksModule, 'renderMarked').mockResolvedValue(copy);
    const [a, b] = addShots([], [png('a.png'), png('b.png')]);
    const upload = vi.fn(async (f: File) => `![${f.name}](att:1)`);
    const marked = { ...b, marks: [num('1', '여기')] };
    const refs = await uploadShots([a, marked], upload);
    expect(upload.mock.calls.map(([f]) => f)).toEqual([a.file, copy]);
    expect(refs[1]).toBe('![bug-표시.png](att:1)\n\n- 1번: 여기');
    expect(marked.file.name).toBe('b.png');
  });
  it('중간에 실패하면 이미 올린 것은 다시 올리지 않는다', async () => {
    let shots: Shot[] = addShots([], [png('a.png'), png('b.png')]);
    const keep = (key: string, md: string) => { shots = keepUploaded(shots, key, md); };
    const upload = vi.fn().mockResolvedValueOnce('A').mockRejectedValueOnce(new Error('끊김')).mockResolvedValueOnce('B');
    await expect(uploadShots(shots, upload, keep)).rejects.toThrow('끊김');
    expect(await uploadShots(shots, upload, keep)).toEqual(['A', 'B']);
    expect(upload).toHaveBeenCalledTimes(3);
  });
});

describe('첨부 줄과 표시 창', () => {
  function Host({ onShots }: { onShots: (s: Shot[]) => void }) {
    const [shots, set] = useState<Shot[]>(() => addShots([], [png()]));
    return <ShotTray shots={shots} onChange={(n) => { set(n); onShots(n); }} />;
  }
  const open = async () => {
    fireEvent.click(screen.getByRole('button', { name: /번호·화살표 표시/ }));
    const img = screen.getByAltText('표시할 스크린샷') as HTMLImageElement;
    Object.defineProperty(img, 'naturalWidth', { value: 1000 });
    Object.defineProperty(img, 'naturalHeight', { value: 500 });
    fireEvent.load(img);
    const area = document.querySelector('.annot-svg')!;
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 250, right: 500, bottom: 250, x: 0, y: 0, toJSON: () => ({}) });
    return area;
  };
  it('찍은 번호를 이미지 좌표로 저장하고, 취소하면 바뀌지 않는다', async () => {
    vi.spyOn(marksModule, 'renderMarked').mockResolvedValue(png());
    const onShots = vi.fn();
    render(<Host onShots={onShots} />);
    let area = await open();
    fireEvent.pointerDown(area, { button: 0, clientX: 100, clientY: 50 });
    fireEvent.pointerUp(area);
    fireEvent.change(screen.getByLabelText('1번 설명'), { target: { value: '경계선' } });
    fireEvent.click(screen.getByText('취소', { selector: 'button' }));
    expect(onShots).not.toHaveBeenCalled();

    area = await open();
    fireEvent.pointerDown(area, { button: 0, clientX: 100, clientY: 50 });
    fireEvent.pointerUp(area);
    fireEvent.change(screen.getByLabelText('1번 설명'), { target: { value: '경계선' } });
    fireEvent.click(screen.getByText('표시 넣기'));
    expect(onShots.mock.calls[0][0][0].marks).toMatchObject([{ kind: 'number', x: 200, y: 100, note: '경계선' }]);
    await waitFor(() => expect(screen.getByText('표시 1')).toBeTruthy());
  });
  it('화살표는 끌어서 그리고 누르기만 하면 버린다. 되돌리기가 된다', async () => {
    render(<Host onShots={vi.fn()} />);
    const area = await open();
    fireEvent.click(screen.getByText('화살표'));
    fireEvent.pointerDown(area, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(area);
    expect(area.querySelectorAll('polygon')).toHaveLength(0);
    fireEvent.pointerDown(area, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(area, { clientX: 200, clientY: 100 });
    fireEvent.pointerUp(area);
    expect(area.querySelectorAll('polygon')).toHaveLength(1);
    fireEvent.click(screen.getByText('되돌리기'));
    expect(area.querySelectorAll('polygon')).toHaveLength(0);
  });
  it('빼면 목록에서 사라진다', () => {
    const onShots = vi.fn();
    render(<Host onShots={onShots} />);
    fireEvent.click(screen.getByRole('button', { name: 'bug.png 빼기' }));
    expect(onShots).toHaveBeenCalledWith([]);
  });
});
