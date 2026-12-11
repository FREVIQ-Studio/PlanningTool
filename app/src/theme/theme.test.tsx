// 테마: 엔진(토큰·대비), 저장소(저장·옮겨 오기·내 테마), 패널, 하드코딩 색 검사
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { contrast, ensureContrast, mix, normalizeHex, parseHex, saturate } from './color';
import { buildTokens, cleanTweaks, contrastReport, tweakedPalette } from './engine';
import { BUILTIN_THEMES, builtinTheme } from './presets';
import {
  LEGACY_KEY, THEME_KEY, activeTheme, applyCurrent, defaultSettings, deleteCustom, duplicateTheme, exportTheme, importTheme,
  parseSettings, renameCustom, resetThemeCache, saveAsCustom, saveSettings, selectTheme, setTweaks, startTheme,
} from './store';
import { ThemePanel } from './ThemePanel';


let dark = false;
beforeEach(() => {
  dark = false;
  vi.stubGlobal('matchMedia', () => ({ matches: dark, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  localStorage.clear();
  resetThemeCache();
  document.documentElement.removeAttribute('style');
  delete document.documentElement.dataset.theme;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('색 계산', () => {
  it('HEX를 읽고 쓴다', () => {
    expect(parseHex('#abc')).toEqual({ r: 170, g: 187, b: 204 });
    expect(parseHex('nope')).toBeNull();
    expect(normalizeHex('1f8a78')).toBe('#1F8A78');
    expect(mix('#000000', '#FFFFFF', 0.5)).toBe('#808080');
  });
  it('대비를 맞춘다', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
    const fixed = ensureContrast('#777777', '#808080', 4.5);
    expect(contrast(fixed, '#808080')).toBeGreaterThanOrEqual(4.5);
  });
  it('채도 0이면 회색', () => {
    const g = parseHex(saturate('#FF0000', 0))!;
    expect(g.r).toBe(g.g);
  });
});

describe('기본 테마', () => {
  it('여러 개의 밝음·어두움 테마와 오너 팔레트 4종이 있다', () => {
    expect(BUILTIN_THEMES.filter((t) => t.scheme === 'light').length).toBeGreaterThanOrEqual(4);
    expect(BUILTIN_THEMES.filter((t) => t.scheme === 'dark').length).toBeGreaterThanOrEqual(8);
    for (const id of ['sunset-plum', 'dusk-lavender', 'crimson-navy', 'deep-teal', 'contrast-light', 'contrast-dark']) expect(builtinTheme(id)).toBeTruthy();
    expect(new Set(BUILTIN_THEMES.map((t) => t.id)).size).toBe(BUILTIN_THEMES.length);
  });

  const extremes = [
    {}, { contrast: 50 }, { contrast: -50 }, { saturation: 100 }, { saturation: -100 },
    { contrast: -50, saturation: 100 }, { colors: { text: '#808080', bg: '#7A7A7A', surface: '#858585', accent: '#888888', selection: '#7F7F7F' } },
    { colors: { text: '#FFFFFF', bg: '#FFFFFF', surface: '#FFFFFF' } }, { colors: { text: '#000000', bg: '#000000', surface: '#000000' } },
  ];
  for (const def of BUILTIN_THEMES) {
    it(`${def.name}: 어떻게 조정해도 글자 대비가 AA 이상`, () => {
      for (const tw of extremes) {
        const t = buildTokens(def, tw);
        for (const r of contrastReport(t)) expect(r.ratio, `${def.id} ${JSON.stringify(tw)} ${r.label}`).toBeGreaterThanOrEqual(def.highContrast && r.label.startsWith('글자') ? 7 : r.min - 0.01);
        for (const name of ['--ok', '--danger', '--warn', '--info']) expect(contrast(t[name], t['--surface'])).toBeGreaterThanOrEqual(4.49);
      }
    });
  }

  it('바꾼 역할에서 파생되던 값은 다시 계산한다', () => {
    const def = builtinTheme('folio-light')!;
    expect(tweakedPalette(def, {}).muted).toBe('#5F6775');
    expect(tweakedPalette(def, { colors: { text: '#5A1010' } }).muted).not.toBe('#5F6775');
  });

  it('조정 값은 범위 안으로 고친다', () => {
    expect(cleanTweaks({ contrast: 999, saturation: -999, colors: { bg: 'red', text: '#fff' } }))
      .toEqual({ contrast: 50, saturation: -100, colors: { text: '#FFFFFF' } });
  });
});

describe('설정 저장', () => {
  it('처음에는 시스템을 따라간다', () => {
    const s = parseSettings(null);
    expect(s.mode).toBe('system');
    expect(activeTheme(s, false).id).toBe('folio-light');
    expect(activeTheme(s, true).id).toBe('folio-dark');
  });
  it('0.7.0의 밝음/어두움 선택을 옮겨 온다', () => {
    expect(parseSettings(null, 'dark')).toMatchObject({ mode: 'manual', themeId: 'folio-dark' });
    expect(parseSettings(null, 'light')).toMatchObject({ mode: 'manual', themeId: 'folio-light' });
  });
  it('망가진 저장본은 기본값으로', () => {
    expect(parseSettings('{not json')).toEqual(defaultSettings());
    expect(parseSettings(JSON.stringify({ mode: 'manual', themeId: 'gone', custom: [{ bad: 1 }] }))).toMatchObject({ themeId: 'folio-light', custom: [] });
  });
  it('저장하면 <html>에 토큰이 붙고 옛 키도 함께 쓴다', () => {
    saveSettings({ ...defaultSettings(), mode: 'manual', themeId: 'deep-teal' });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('#031716');
    expect(localStorage.getItem(LEGACY_KEY)).toBe('dark');
    expect(JSON.parse(localStorage.getItem(THEME_KEY)!).themeId).toBe('deep-teal');
  });
  it('다른 창에서 바꾸면 storage 이벤트로 따라간다', () => {
    startTheme();
    expect(document.documentElement.dataset.theme).toBe('light');
    localStorage.setItem(THEME_KEY, JSON.stringify({ ...defaultSettings(), mode: 'manual', themeId: 'sunset-plum' }));
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY }));
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('#1B1931');
  });
  it('시스템 따라가기에서 테마를 고르면 그 밝기 자리에 들어간다', () => {
    const s = selectTheme(defaultSettings(), builtinTheme('frost')!);
    expect(s).toMatchObject({ lightId: 'folio-light', darkId: 'frost' });
    dark = true;
    resetThemeCache();
    localStorage.setItem(THEME_KEY, JSON.stringify(s));
    expect(applyCurrent().id).toBe('frost');
  });
});

describe('내 테마', () => {
  it('조정을 굳혀 저장·복제·이름 바꾸기·지우기', () => {
    let s = setTweaks(defaultSettings(), 'folio-light', { colors: { accent: '#C2417A' } });
    const saved = saveAsCustom(s, builtinTheme('folio-light')!, '분홍');
    s = saved.settings;
    const mine = s.custom.find((c) => c.id === saved.id)!;
    expect(mine).toMatchObject({ name: '분홍', scheme: 'light' });
    expect(mine.palette.accent).toBe('#C2417A');
    expect(s.lightId).toBe(saved.id);
    const dup = duplicateTheme(s, mine);
    expect(dup.settings.custom.at(-1)!.name).toBe('분홍 사본');
    s = renameCustom(dup.settings, saved.id, '  진분홍 ');
    expect(s.custom.find((c) => c.id === saved.id)!.name).toBe('진분홍');
    const dupId = dup.id;
    expect(s.lightId).toBe(dupId);
    s = deleteCustom(s, dupId);
    expect(s.custom.some((c) => c.id === dupId)).toBe(false);
    expect(s.lightId).toBe('folio-light');
  });
  it('JSON으로 내보내고 다시 가져온다', () => {
    const def = builtinTheme('crimson-navy')!;
    const json = exportTheme(def, { contrast: 20 });
    const back = importTheme(json);
    expect(back.id).toMatch(/^custom-/);
    expect(back.name).toBe('진홍 네이비');
    expect(back.scheme).toBe('dark');
    expect(back.palette.bg).not.toBe(def.palette.bg);
  });
  it('잘못된 파일은 알려 준다', () => {
    expect(() => importTheme('nope')).toThrow('JSON');
    expect(() => importTheme(JSON.stringify({ format: 'other' }))).toThrow('Folio 테마');
    expect(() => importTheme(JSON.stringify({ scheme: 'dark', palette: { bg: '#000' } }))).toThrow('HEX');
  });
});

describe('테마 패널', () => {
  it('테마를 고르고, 따라가기를 끄고, 색을 바꾸고 되돌린다', () => {
    startTheme();
    render(<ThemePanel />);
    const darkGroup = screen.getByRole('radiogroup', { name: '어두움 테마' });
    fireEvent.click(within(darkGroup).getByRole('radio', { name: /라운지/ }));
    // 시스템이 밝음이라 어두울 때 자리에만 들어간다
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.click(screen.getByRole('checkbox', { name: /시스템/ }));
    fireEvent.click(within(darkGroup).getByRole('radio', { name: /노을 보라/ }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('#1B1931');

    fireEvent.change(screen.getByLabelText('배경 HEX'), { target: { value: '#101010' } });
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('#101010');
    fireEvent.click(screen.getByRole('button', { name: '기본값으로 되돌리기' }));
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('#1B1931');

    fireEvent.change(screen.getByRole('slider', { name: '대비' }), { target: { value: '30' } });
    expect(JSON.parse(localStorage.getItem(THEME_KEY)!).tweaks['sunset-plum']).toEqual({ contrast: 30 });
  });

  it('내 테마로 저장하면 내 테마 칸에 생긴다', () => {
    startTheme();
    render(<ThemePanel />);
    fireEvent.click(screen.getByRole('button', { name: /내 테마로 저장/ }));
    fireEvent.change(screen.getByLabelText('테마 이름'), { target: { value: '나의 초록' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const mine = screen.getByRole('radiogroup', { name: '내 테마 테마' });
    expect(within(mine).getByRole('radio', { name: /나의 초록/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /이름 바꾸기/ })).toBeTruthy();
  });
});
// tokens.css 기본값과 CSS 하드코딩 색 검사는 scripts/theme-css.test.mjs(파일을 직접 읽는다)
