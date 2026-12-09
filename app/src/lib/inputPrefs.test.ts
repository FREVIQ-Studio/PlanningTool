import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_INPUT_PREFS, comboFromEvent, getInputPrefs, keyConflict, matchesCombo, normalizeInputPrefs, resetInputPrefs,
  saveInputPrefs, setInputPrefsUser, shortcutGroups,
} from './inputPrefs';
import { GestureRecognizer } from './mouseGestures';

const ev = (key: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) =>
  ({ key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

afterEach(() => { setInputPrefsUser('u1'); resetInputPrefs(); setInputPrefsUser(null); localStorage.clear(); });

describe('단축키 조합', () => {
  it('키 입력을 조합 문자열로 바꾼다', () => {
    expect(comboFromEvent(ev('k', { ctrlKey: true }))).toBe('Ctrl+K');
    expect(comboFromEvent(ev('ArrowLeft', { altKey: true }))).toBe('Alt+ArrowLeft');
    expect(comboFromEvent(ev('?', { shiftKey: true }))).toBe('?');
    expect(comboFromEvent(ev('S', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+S');
    expect(comboFromEvent(ev('Control', { ctrlKey: true }))).toBeNull();
    expect(matchesCombo(ev('F1'), ['F1', '?'])).toBe(true);
    expect(matchesCombo(ev('ArrowLeft', { altKey: true, shiftKey: true }), ['Alt+ArrowLeft'])).toBe(false);
  });

  it('겹치는 키·예약 키·글자 키를 막는다', () => {
    const p = DEFAULT_INPUT_PREFS;
    expect(keyConflict(p, 'back', 'Ctrl+K')).toContain('검색');
    expect(keyConflict(p, 'back', 'Ctrl+C')).toContain('복사');
    expect(keyConflict(p, 'palette', 'Ctrl+Shift+S')).toContain('저장 후 확정');
    expect(keyConflict(p, 'back', 'A')).toContain('Ctrl');
    expect(keyConflict(p, 'back', 'Alt+B')).toBeNull();
    expect(keyConflict(p, 'help', 'F2')).toBeNull();
  });
});

describe('설정 저장', () => {
  it('잘못된 값은 기본값으로 채운다', () => {
    const p = normalizeInputPrefs({ swipeThreshold: 5, gestureMinDistance: 'x', gestureMap: { L: 'forward', R: 'hack' }, keys: { back: [1] } });
    expect(p.swipeThreshold).toBe(60);
    expect(p.gestureMinDistance).toBe(30);
    expect(p.gestureMap.L).toBe('forward');
    expect(p.gestureMap.R).toBe('forward');
    expect(p.keys.back).toEqual(['Alt+ArrowLeft']);
  });

  it('사용자별로 이 PC에 저장하고 기본값으로 복원한다', () => {
    setInputPrefsUser('u1');
    saveInputPrefs({ ...getInputPrefs(), swipe: false, keys: { ...getInputPrefs().keys, back: ['Alt+B'] } });
    setInputPrefsUser('u2');
    expect(getInputPrefs().swipe).toBe(true);
    setInputPrefsUser('u1');
    expect(getInputPrefs().swipe).toBe(false);
    expect(getInputPrefs().keys.back).toEqual(['Alt+B']);
    resetInputPrefs();
    expect(getInputPrefs()).toEqual(DEFAULT_INPUT_PREFS);
  });

  it('도움말 목록은 설정을 따른다', () => {
    const rows = (p = DEFAULT_INPUT_PREFS) => shortcutGroups(p).flatMap((g) => g.rows);
    expect(rows().map((r) => r[0])).toEqual(expect.arrayContaining(['오른쪽 버튼 끌기 ←', '오른쪽 버튼 끌기 ↓→', 'Alt + ← / Alt + →', 'Ctrl + Shift + S']));
    const custom = rows({ ...DEFAULT_INPUT_PREFS, swipe: false, gestures: false, keys: { ...DEFAULT_INPUT_PREFS.keys, palette: ['Ctrl+P'] } });
    expect(custom.some((r) => r[0].includes('스와이프'))).toBe(false);
    expect(custom.some((r) => r[0].includes('오른쪽 버튼'))).toBe(false);
    expect(custom.find((r) => r[1].startsWith('검색'))?.[0]).toBe('Ctrl + P');
  });
});

describe('마우스 제스처 인식', () => {
  const draw = (min: number, path: [number, number][]) => {
    const r = new GestureRecognizer(path[0][0], path[0][1], min);
    for (const [x, y] of path.slice(1)) r.move(x, y);
    return r;
  };
  it('방향 조합을 만든다', () => {
    expect(draw(30, [[100, 100], [80, 102], [40, 104]]).pattern).toBe('L');
    expect(draw(30, [[100, 100], [101, 140], [102, 180], [150, 182], [200, 185]]).pattern).toBe('DR');
    expect(draw(30, [[100, 100], [100, 60], [100, 20], [100, 80], [100, 120]]).pattern).toBe('UD');
  });
  it('최소 거리보다 짧으면 제스처가 아니다(오른쪽 클릭 메뉴 유지)', () => {
    const r = draw(30, [[100, 100], [110, 105], [120, 98]]);
    expect(r.isGesture).toBe(false);
    expect(draw(10, [[100, 100], [110, 105], [120, 98]]).pattern).toBe('R');
  });
  it('너무 많이 꺾으면 무효', () => {
    expect(draw(20, [[0, 0], [30, 0], [30, 30], [0, 30], [0, 0], [30, 0]]).pattern).toBe('');
  });
});
