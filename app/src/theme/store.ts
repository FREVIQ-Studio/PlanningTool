// 테마 설정 저장소. 이 PC(웹뷰 localStorage)에 저장하고, 같은 앱의 다른 창(알림 창, 플로팅 창)은
// storage 이벤트로 바로 따라 바꾼다. 시스템 밝음/어두움 따라가기를 켜면 OS 설정이 바뀔 때마다 다시 적용한다.
//
// 다른 창에서 쓰는 법: 창 시작 코드에서 `startTheme()` 한 번(토큰 CSS는 '../styles/tokens.css' import).
import { applyTokens, buildTokens, cleanTweaks, tweakedPalette, type ThemeTweaks } from './engine';
import { isHex, normalizeHex } from './color';
import {
  BUILTIN_THEMES, DEFAULT_DARK_ID, DEFAULT_LIGHT_ID, builtinTheme,
  type Scheme, type ThemeDef, type ThemePalette,
} from './presets';

export const THEME_KEY = 'folio-theme';
/** 0.7.0까지 쓰던 밝음/어두움 키. 처음 한 번 옮겨 오고, 옛 창(알림 창)을 위해 계속 함께 쓴다 */
export const LEGACY_KEY = 'ui-theme';
export const THEME_EVENT = 'folio-theme-change';

export type ThemeMode = 'system' | 'manual';

export interface ThemeSettings {
  v: 1;
  mode: ThemeMode;
  /** 직접 고른 테마(mode=manual) */
  themeId: string;
  /** 시스템이 밝음/어두움일 때 쓸 테마(mode=system) */
  lightId: string;
  darkId: string;
  /** 테마별 조정 */
  tweaks: Record<string, ThemeTweaks>;
  /** 내 테마 */
  custom: ThemeDef[];
}

export function defaultSettings(): ThemeSettings {
  return { v: 1, mode: 'system', themeId: DEFAULT_LIGHT_ID, lightId: DEFAULT_LIGHT_ID, darkId: DEFAULT_DARK_ID, tweaks: {}, custom: [] };
}

const MAX_CUSTOM = 50;
const NAME_MAX = 40;

export function cleanName(v: unknown, fallback = '내 테마'): string {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, NAME_MAX) : '';
  return s || fallback;
}

/** 바깥에서 온 테마(저장본·가져오기 파일)를 검사한다. 쓸 수 없으면 null */
export function cleanThemeDef(v: unknown, id?: string): ThemeDef | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const scheme: Scheme | null = o.scheme === 'light' || o.scheme === 'dark' ? o.scheme : null;
  const pal = o.palette && typeof o.palette === 'object' ? o.palette as Record<string, unknown> : null;
  if (!scheme || !pal) return null;
  const required = ['bg', 'surface', 'text', 'line', 'accent'] as const;
  if (!required.every((k) => isHex(pal[k]))) return null;
  const palette: ThemePalette = {
    bg: normalizeHex(pal.bg as string), surface: normalizeHex(pal.surface as string), text: normalizeHex(pal.text as string),
    line: normalizeHex(pal.line as string), accent: normalizeHex(pal.accent as string),
  };
  for (const k of ['selection', 'surface2', 'muted', 'link'] as const) if (isHex(pal[k])) palette[k] = normalizeHex(pal[k] as string);
  const swatches = Array.isArray(o.swatches) ? o.swatches.filter(isHex).slice(0, 12).map((c) => normalizeHex(c)) : undefined;
  const rawId = id ?? (typeof o.id === 'string' && /^custom-[a-z0-9-]{1,40}$/.test(o.id) ? o.id : newCustomId());
  return {
    id: rawId, name: cleanName(o.name), scheme, palette,
    ...(swatches?.length ? { swatches } : {}),
    ...(o.highContrast === true ? { highContrast: true } : {}),
  };
}

export function newCustomId(): string {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `custom-${Date.now().toString(36)}-${rand}`;
}

/** 저장본을 읽어 안전한 설정으로 만든다 */
export function parseSettings(raw: string | null, legacy: string | null = null): ThemeSettings {
  const base = defaultSettings();
  if (!raw) {
    // 0.7.0 이전: 밝음/어두움만 저장했다
    if (legacy === 'light') return { ...base, mode: 'manual', themeId: DEFAULT_LIGHT_ID };
    if (legacy === 'dark') return { ...base, mode: 'manual', themeId: DEFAULT_DARK_ID };
    return base;
  }
  let o: Record<string, unknown>;
  try { o = JSON.parse(raw) as Record<string, unknown>; } catch { return base; }
  if (!o || typeof o !== 'object') return base;
  const custom: ThemeDef[] = [];
  if (Array.isArray(o.custom)) {
    for (const c of o.custom.slice(0, MAX_CUSTOM)) {
      const def = cleanThemeDef(c);
      if (def && !custom.some((x) => x.id === def.id)) custom.push(def);
    }
  }
  const known = (id: unknown): id is string => typeof id === 'string' && (!!builtinTheme(id) || custom.some((c) => c.id === id));
  const tweaks: Record<string, ThemeTweaks> = {};
  if (o.tweaks && typeof o.tweaks === 'object') {
    for (const [id, t] of Object.entries(o.tweaks as Record<string, unknown>)) if (known(id)) tweaks[id] = cleanTweaks(t);
  }
  return {
    v: 1,
    mode: o.mode === 'manual' ? 'manual' : 'system',
    themeId: known(o.themeId) ? o.themeId : base.themeId,
    lightId: known(o.lightId) ? o.lightId : base.lightId,
    darkId: known(o.darkId) ? o.darkId : base.darkId,
    tweaks,
    custom,
  };
}

export function allThemes(s: ThemeSettings): ThemeDef[] {
  return [...BUILTIN_THEMES, ...s.custom];
}

export function findTheme(s: ThemeSettings, id: string): ThemeDef | undefined {
  return builtinTheme(id) ?? s.custom.find((c) => c.id === id);
}

export function systemPrefersDark(): boolean {
  try { return matchMedia('(prefers-color-scheme: dark)').matches; } catch { return false; }
}

/** 지금 보여야 할 테마 */
export function activeThemeId(s: ThemeSettings, systemDark = systemPrefersDark()): string {
  if (s.mode === 'manual') return s.themeId;
  return systemDark ? s.darkId : s.lightId;
}

export function activeTheme(s: ThemeSettings, systemDark = systemPrefersDark()): ThemeDef {
  const id = activeThemeId(s, systemDark);
  return findTheme(s, id) ?? builtinTheme(systemDark ? DEFAULT_DARK_ID : DEFAULT_LIGHT_ID)!;
}

// ── 읽기·쓰기 ───────────────────────────────

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

let cache: ThemeSettings | null = null;

export function loadSettings(): ThemeSettings {
  if (cache) return cache;
  const st = storage();
  let raw: string | null = null, legacy: string | null = null;
  try { raw = st?.getItem(THEME_KEY) ?? null; legacy = st?.getItem(LEGACY_KEY) ?? null; } catch { /* 저장소 없이도 동작한다 */ }
  cache = parseSettings(raw, legacy);
  return cache;
}

const listeners = new Set<(s: ThemeSettings) => void>();

export function subscribeTheme(fn: (s: ThemeSettings) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function emit(s: ThemeSettings) {
  for (const fn of listeners) fn(s);
  try { window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: s })); } catch { /* 창이 없는 시험 환경 */ }
}

/** 설정을 저장하고 이 창에 바로 적용한다(다른 창은 storage 이벤트로 따라온다) */
export function saveSettings(next: ThemeSettings): void {
  cache = next;
  const st = storage();
  try {
    st?.setItem(THEME_KEY, JSON.stringify(next));
    // 옛 창(0.7.0 알림 창 등)이 밝기라도 맞추도록 함께 쓴다
    st?.setItem(LEGACY_KEY, activeTheme(next).scheme);
  } catch { /* 저장하지 못해도 이 창에는 적용한다 */ }
  applyCurrent();
  emit(next);
}

export function updateSettings(fn: (s: ThemeSettings) => ThemeSettings): ThemeSettings {
  const next = fn(loadSettings());
  saveSettings(next);
  return next;
}

let windowScheme: Scheme | null = null;

/**
 * 이 창만 앱 테마와 상관없이 Folio 라이트·다크로 보인다(알림 창의 화이트·다크). null이면 다시 앱 테마를 따른다.
 * 저장하지 않으니 다른 창과 앱 테마 설정은 그대로다.
 */
export function setWindowScheme(scheme: Scheme | null): void {
  if (windowScheme === scheme) return;
  windowScheme = scheme;
  applyCurrent();
}

/** 지금 설정을 이 창에 적용한다 */
export function applyCurrent(root?: HTMLElement): ThemeDef {
  if (windowScheme) {
    const fixed = builtinTheme(windowScheme === 'dark' ? DEFAULT_DARK_ID : DEFAULT_LIGHT_ID)!;
    if (typeof document !== 'undefined') applyTokens(buildTokens(fixed), fixed.scheme, root);
    return fixed;
  }
  const s = loadSettings();
  const def = activeTheme(s);
  if (typeof document !== 'undefined') applyTokens(buildTokens(def, s.tweaks[def.id]), def.scheme, root);
  return def;
}

let started = false;

/** 창 시작 때 한 번. 지금 테마를 적용하고 시스템 밝기·다른 창의 변경을 따라간다 */
export function startTheme(): void {
  applyCurrent();
  if (started || typeof window === 'undefined') return;
  started = true;
  try {
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      const s = loadSettings();
      if (s.mode === 'system') { applyCurrent(); emit(s); }
    });
  } catch { /* matchMedia 없는 환경 */ }
  window.addEventListener('storage', (e) => {
    if (e.key !== THEME_KEY && e.key !== null) return;
    cache = null;
    const s = loadSettings();
    applyCurrent();
    emit(s);
  });
}

/** 시험용: 캐시를 비운다 */
export function resetThemeCache(): void { cache = null; }

// ── 가져오기·내보내기 ───────────────────────

export const EXPORT_FORMAT = 'folio-theme';

export function exportTheme(def: ThemeDef, tweaks?: ThemeTweaks): string {
  // 조정까지 굳혀서 내보낸다(받는 쪽은 조정 없이 같은 색을 본다)
  const palette = tweaks && Object.keys(tweaks).length ? bakePalette(def, tweaks) : def.palette;
  return JSON.stringify({
    format: EXPORT_FORMAT, version: 1, name: def.name, scheme: def.scheme, palette,
    ...(def.swatches ? { swatches: def.swatches } : {}),
    ...(def.highContrast ? { highContrast: true } : {}),
  }, null, 2);
}

export function importTheme(text: string): ThemeDef {
  let o: unknown;
  try { o = JSON.parse(text); } catch { throw new Error('JSON 파일이 아닙니다.'); }
  const rec = o && typeof o === 'object' ? o as Record<string, unknown> : null;
  if (!rec || (rec.format !== undefined && rec.format !== EXPORT_FORMAT)) throw new Error('Folio 테마 파일이 아닙니다.');
  const def = cleanThemeDef(rec, newCustomId());
  if (!def) throw new Error('테마 색(bg·surface·text·line·accent)이 빠졌거나 HEX가 아닙니다.');
  return def;
}


/** 조정을 팔레트에 굳힌다(내 테마로 저장, 내보내기) */
export function bakePalette(def: ThemeDef, tweaks: ThemeTweaks = {}): ThemePalette {
  const p = tweakedPalette(def, tweaks);
  const out: ThemePalette = { bg: p.bg, surface: p.surface, text: p.text, line: p.line, accent: p.accent };
  for (const k of ['selection', 'surface2', 'muted', 'link'] as const) if (p[k]) out[k] = normalizeHex(p[k]!);
  return out;
}

// ── 내 테마 다루기 ─────────────────────────

export function saveAsCustom(s: ThemeSettings, from: ThemeDef, name: string): { settings: ThemeSettings; id: string } {
  const def: ThemeDef = {
    id: newCustomId(), name: cleanName(name), scheme: from.scheme,
    palette: bakePalette(from, s.tweaks[from.id]),
    ...(from.swatches ? { swatches: [...from.swatches] } : {}),
    ...(from.highContrast ? { highContrast: true } : {}),
  };
  return { settings: selectTheme({ ...s, custom: [...s.custom, def].slice(-MAX_CUSTOM) }, def), id: def.id };
}

export function duplicateTheme(s: ThemeSettings, from: ThemeDef): { settings: ThemeSettings; id: string } {
  return saveAsCustom(s, from, `${from.name} 사본`);
}

export function renameCustom(s: ThemeSettings, id: string, name: string): ThemeSettings {
  return { ...s, custom: s.custom.map((c) => (c.id === id ? { ...c, name: cleanName(name, c.name) } : c)) };
}

export function deleteCustom(s: ThemeSettings, id: string): ThemeSettings {
  const tweaks = { ...s.tweaks };
  delete tweaks[id];
  const gone = (x: string, fallback: string) => (x === id ? fallback : x);
  return {
    ...s, tweaks, custom: s.custom.filter((c) => c.id !== id),
    themeId: gone(s.themeId, DEFAULT_LIGHT_ID), lightId: gone(s.lightId, DEFAULT_LIGHT_ID), darkId: gone(s.darkId, DEFAULT_DARK_ID),
  };
}

export function addImported(s: ThemeSettings, def: ThemeDef): ThemeSettings {
  return selectTheme({ ...s, custom: [...s.custom, def].slice(-MAX_CUSTOM) }, def);
}

/** 테마를 고른다. 시스템 따라가기 중이면 그 밝기 자리에 넣는다 */
export function selectTheme(s: ThemeSettings, def: ThemeDef): ThemeSettings {
  if (s.mode === 'system') return def.scheme === 'dark' ? { ...s, darkId: def.id } : { ...s, lightId: def.id };
  return { ...s, themeId: def.id };
}

export function setTweaks(s: ThemeSettings, id: string, tweaks: ThemeTweaks): ThemeSettings {
  const next = { ...s.tweaks };
  const clean = cleanTweaks(tweaks);
  if (Object.keys(clean).length) next[id] = clean; else delete next[id];
  return { ...s, tweaks: next };
}

