// 테마 엔진: 테마(바탕 색 몇 개) + 사용자 조정 → 앱 전체 CSS 변수(디자인 토큰).
// 모든 창(본 창, 알림 창, 플로팅 창)이 같은 함수로 토큰을 만들어 <html>에 붙인다.
// 글자 대비는 마지막에 WCAG AA(4.5:1, 고대비 테마 7:1)로 다시 맞춘다. 사용자가 어떤 색을 골라도 글자는 읽힌다.
import { alpha, contrast, ensureContrast, isHex, mix, normalizeHex, readableOn, saturate } from './color';
import { COLOR_ROLES, type ColorRole, type Scheme, type ThemeDef, type ThemePalette } from './presets';

/** 테마 안에서 사용자가 바꾼 것. 테마마다 따로 저장한다 */
export interface ThemeTweaks {
  /** 역할별 색 바꾸기(강조색 포함) */
  colors?: Partial<Record<ColorRole, string>>;
  /** 대비 -50 ~ 50 (0이면 그대로) */
  contrast?: number;
  /** 채도 -100 ~ 100 (0이면 그대로) */
  saturation?: number;
}

export const CONTRAST_RANGE = { min: -50, max: 50 } as const;
export const SATURATION_RANGE = { min: -100, max: 100 } as const;

export type Tokens = Record<string, string>;

const WHITE = '#FFFFFF';
const BLACK = '#000000';

const clampNum = (v: unknown, lo: number, hi: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : 0;

/** 저장된 조정 값을 안전한 범위로 고친다 */
export function cleanTweaks(t: unknown): ThemeTweaks {
  if (!t || typeof t !== 'object') return {};
  const o = t as Record<string, unknown>;
  const colors: Partial<Record<ColorRole, string>> = {};
  if (o.colors && typeof o.colors === 'object') {
    for (const role of COLOR_ROLES) {
      const v = (o.colors as Record<string, unknown>)[role];
      if (isHex(v)) colors[role] = normalizeHex(v);
    }
  }
  const out: ThemeTweaks = {};
  if (Object.keys(colors).length) out.colors = colors;
  const c = clampNum(o.contrast, CONTRAST_RANGE.min, CONTRAST_RANGE.max);
  const s = clampNum(o.saturation, SATURATION_RANGE.min, SATURATION_RANGE.max);
  if (c) out.contrast = c;
  if (s) out.saturation = s;
  return out;
}

export function hasTweaks(t: ThemeTweaks | undefined): boolean {
  return !!t && (!!t.contrast || !!t.saturation || !!(t.colors && Object.keys(t.colors).length));
}

/** 사용자가 고를 수 있는 6가지 역할의 처음 값(테마 그대로) */
export function baseRoles(def: ThemeDef): Record<ColorRole, string> {
  const p = def.palette;
  const dark = def.scheme === 'dark';
  return {
    bg: normalizeHex(p.bg),
    surface: normalizeHex(p.surface),
    text: normalizeHex(p.text),
    line: normalizeHex(p.line),
    accent: normalizeHex(p.accent),
    selection: normalizeHex(p.selection ?? mix(p.surface, p.accent, dark ? 0.22 : 0.14)),
  };
}

/**
 * 조정을 반영한 팔레트. 색 바꾸기 → 채도 → 대비 순서다.
 * 사용자가 바꾼 역할이 있으면, 그 역할에서 파생되던 보조 값(surface2, muted, link)은 다시 계산한다.
 */
export function tweakedPalette(def: ThemeDef, tweaks: ThemeTweaks = {}): ThemePalette {
  const dark = def.scheme === 'dark';
  const roles = { ...baseRoles(def), ...(tweaks.colors ?? {}) };
  const changed = (r: ColorRole) => !!tweaks.colors?.[r];
  const p = def.palette;
  const out: ThemePalette = {
    ...roles,
    surface2: changed('surface') || changed('bg') || !p.surface2 ? undefined : normalizeHex(p.surface2),
    muted: changed('text') || changed('surface') || !p.muted ? undefined : normalizeHex(p.muted),
    link: changed('accent') || !p.link ? undefined : normalizeHex(p.link),
  };
  if (!out.surface2) out.surface2 = mix(roles.surface, roles.bg, dark ? 0.5 : 0.45);
  if (!out.muted) out.muted = mix(roles.text, roles.surface, 0.4);
  if (!out.link) out.link = roles.accent;

  const keys = ['bg', 'surface', 'surface2', 'text', 'muted', 'line', 'accent', 'selection', 'link'] as const;

  const sat = (tweaks.saturation ?? 0) / 100;
  if (sat) for (const k of keys) out[k] = saturate(out[k]!, Math.max(0, 1 + sat));

  const k = (tweaks.contrast ?? 0) / 100;
  if (k > 0) {
    const far = dark ? BLACK : WHITE;
    const near = dark ? WHITE : BLACK;
    out.bg = mix(out.bg, far, k * 0.6);
    out.surface = mix(out.surface, far, k * 0.5);
    out.surface2 = mix(out.surface2!, far, k * 0.4);
    out.text = mix(out.text, near, k * 1.2);
    out.muted = mix(out.muted!, out.text, k * 0.8);
    out.line = mix(out.line, out.text, k * 0.6);
  } else if (k < 0) {
    const a = -k;
    out.text = mix(out.text, out.surface, a * 0.5);
    out.muted = mix(out.muted!, out.surface, a * 0.4);
    out.line = mix(out.line, out.surface, a * 0.6);
    out.bg = mix(out.bg, out.surface, a * 0.6);
  }
  return out;
}

const STATUS = {
  light: { ok: '#137641', danger: '#B42326', warn: '#98430D', info: '#2252B4' },
  dark: { ok: '#4ADE80', danger: '#F87171', warn: '#FBBF24', info: '#7AA7FF' },
} as const;
const CATEGORY = {
  light: { planning: '#7C5CD6', dev: '#2F7DE1', art3d: '#D9822B', common: '#7D8696' },
  dark: { planning: '#A78BFA', dev: '#70A5FA', art3d: '#F3A957', common: '#A9B3C3' },
} as const;
const HIGHLIGHT = { light: '#FACC15', dark: '#FACC15' } as const;

/** 여러 바탕 모두에 대해 대비를 맞춘다 */
function onAll(fg: string, bgs: string[], ratio: number): string {
  let c = fg;
  // 바탕 순서에 따라 한쪽만 맞는 일이 없게 두 번 돈다
  for (let i = 0; i < 2; i++) for (const bg of bgs) c = ensureContrast(c, bg, ratio);
  return c;
}

/** 팔레트에서 앱 전체 토큰을 만든다 */
export function buildTokens(def: ThemeDef, tweaks: ThemeTweaks = {}): Tokens {
  const scheme: Scheme = def.scheme;
  const dark = scheme === 'dark';
  const p = tweakedPalette(def, tweaks);
  const textMin = def.highContrast ? 7 : 4.5;
  let bg = p.bg, surface = p.surface, surface2 = p.surface2!;
  let text = onAll(p.text, [bg, surface, surface2], textMin);
  // 바탕이 중간 밝기라 글자만 옮겨서는 닿지 않으면 바탕을 글자 반대쪽으로 민다
  if ([bg, surface, surface2].some((g) => contrast(text, g) < textMin)) {
    const away = (g: string) => ensureContrast(g, text, textMin);
    bg = away(bg); surface = away(surface); surface2 = away(surface2);
    text = onAll(text, [bg, surface, surface2], textMin);
  }
  const grounds = [bg, surface, surface2];

  const muted = onAll(p.muted!, grounds, textMin);
  const line = def.highContrast ? onAll(p.line, [bg, surface], 3) : p.line;
  const lineStrong = onAll(mix(line, text, 0.22), [surface], 1.6);
  // 선택 바탕 위에도 보통 글자색을 쓰므로, 선택 색을 글자와 대비가 나게 맞춘다
  const selection = ensureContrast(p.selection!, text, textMin);
  const accent = onAll(p.accent, [bg, surface], 3);
  const link = onAll(p.link!, [...grounds, selection], textMin);
  const accentStrong = onAll(mix(accent, dark ? WHITE : BLACK, 0.18), [surface, selection], textMin);

  // 채운 버튼: 강조색 바탕 + 잘 읽히는 글자
  let primaryBg = dark ? accent : mix(accent, BLACK, 0.12);
  const onPrimary = readableOn(primaryBg);
  primaryBg = ensureContrast(primaryBg, onPrimary, 4.5);
  const gradEnd = mix(primaryBg, onPrimary === WHITE ? BLACK : WHITE, 0.22);
  const navy = text;
  const onNavy = onAll(dark ? bg : surface, [navy], 4.5);

  const status = STATUS[scheme];
  const statusTokens: Tokens = {};
  for (const [name, base] of Object.entries(status)) {
    const back = mix(surface, base, dark ? 0.16 : 0.1);
    const fg = onAll(base, [surface, back], 4.5);
    statusTokens[`--${name}`] = fg;
    statusTokens[`--${name}-bg`] = back;
    statusTokens[`--on-${name}`] = readableOn(fg);
  }
  const cat = CATEGORY[scheme];
  const catTokens: Tokens = {};
  for (const [name, base] of Object.entries(cat)) catTokens[`--${name}`] = onAll(base, [surface], 3);

  const hl = HIGHLIGHT[scheme];

  return {
    '--bg': bg,
    '--surface': surface,
    '--surface-2': surface2,
    '--line': line,
    '--line-strong': lineStrong,
    '--text': text,
    '--muted': muted,
    '--navy': navy,
    '--on-navy': onNavy,
    '--accent': accent,
    '--accent-strong': accentStrong,
    '--accent-weak': selection,
    '--selection': selection,
    '--on-selection': onAll(text, [selection], textMin),
    '--link': link,
    '--on-primary': onPrimary,
    '--primary-bg': primaryBg,
    '--hero-text': onPrimary,
    '--accent-grad': `linear-gradient(135deg,${primaryBg} 0%,${mix(primaryBg, gradEnd, 0.5)} 55%,${gradEnd} 100%)`,
    ...statusTokens,
    '--danger-line': mix(statusTokens['--danger'], surface, 0.7),
    '--chart-1': accent,
    '--chart-2': mix(accent, surface, 0.45),
    '--chart-3': statusTokens['--info'],
    '--chart-4': mix(statusTokens['--info'], surface, 0.45),
    '--chart-5': mix(muted, surface, 0.55),
    ...catTokens,
    '--hl-bg': alpha(hl, dark ? 0.13 : 0.24),
    '--hl-focus': alpha(hl, dark ? 0.28 : 0.45),
    '--hl-line': dark ? hl : '#CA8A04',
    '--hl-text': onAll(dark ? '#FDE68A' : '#713F12', [mix(surface, hl, dark ? 0.13 : 0.24)], 4.5),
    '--on-vivid': WHITE,
    '--paper': WHITE,
    '--backdrop': dark ? alpha(BLACK, 0.6) : alpha('#09101B', 0.48),
    '--scrim': alpha(BLACK, 0.75),
    '--shadow-card': dark ? 'none' : `0 1px 2px ${alpha(text, 0.04)},0 6px 20px ${alpha(text, 0.06)}`,
    '--shadow-pop': dark ? `0 12px 32px ${alpha(BLACK, 0.32)}` : `0 12px 32px ${alpha(text, 0.14)}`,
    '--shadow-soft': dark ? `0 2px 8px ${alpha(BLACK, 0.3)}` : `0 2px 8px ${alpha(text, 0.1)}`,
  };
}

/** 미리보기·시험용 대비 점검: 글자와 바탕 쌍의 대비 */
export function contrastReport(tokens: Tokens): { label: string; ratio: number; min: number }[] {
  const pairs: [string, string, string, number][] = [
    ['글자 / 배경', '--text', '--bg', 4.5],
    ['글자 / 표면', '--text', '--surface', 4.5],
    ['보조 글자 / 표면', '--muted', '--surface', 4.5],
    ['링크 / 표면', '--link', '--surface', 4.5],
    ['버튼 글자 / 버튼', '--on-primary', '--primary-bg', 4.5],
    ['글자 / 선택', '--on-selection', '--selection', 4.5],
  ];
  return pairs.map(([label, a, b, min]) => ({ label, ratio: contrast(tokens[a], tokens[b]), min }));
}

/** <html>(또는 주어진 요소)에 토큰을 붙인다 */
export function applyTokens(tokens: Tokens, scheme: Scheme, root: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  root.style.colorScheme = scheme;
  root.dataset.theme = scheme;
}
