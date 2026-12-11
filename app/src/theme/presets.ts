// Folio 기본 테마. 이름과 색은 Folio가 직접 정했다(다른 제품의 팔레트를 그대로 옮기지 않았다).
// 각 테마는 몇 가지 바탕 색만 정하고, 나머지 토큰(보조 글자, 링크, 상태 색 등)은 engine.ts가 계산한다.
// 글자 대비(WCAG AA 4.5:1, 고대비는 7:1)는 엔진이 마지막에 다시 맞춘다.

export type Scheme = 'light' | 'dark';

/** 사용자가 직접 고를 수 있는 바탕 역할 */
export const COLOR_ROLES = ['bg', 'surface', 'text', 'line', 'selection', 'accent'] as const;
export type ColorRole = typeof COLOR_ROLES[number];

export interface ThemePalette {
  bg: string;
  surface: string;
  text: string;
  line: string;
  accent: string;
  /** 고른 행·강조 배경. 없으면 강조색을 표면에 옅게 섞는다 */
  selection?: string;
  /** 표면 위 한 단계 진한 면(입력칸, 표 머리). 없으면 표면과 배경 사이 */
  surface2?: string;
  /** 보조 글자. 없으면 글자색을 표면 쪽으로 섞는다 */
  muted?: string;
  /** 링크·보조 강조. 없으면 강조색 */
  link?: string;
}

export interface ThemeDef {
  id: string;
  name: string;
  scheme: Scheme;
  palette: ThemePalette;
  /** 강조색 빠른 선택 칸에 보일 색(테마 팔레트) */
  swatches?: string[];
  /** 고대비: 글자 대비를 7:1로 맞춘다 */
  highContrast?: boolean;
}

export const DEFAULT_LIGHT_ID = 'folio-light';
export const DEFAULT_DARK_ID = 'folio-dark';

export const BUILTIN_THEMES: ThemeDef[] = [
  // ── 밝음 ───────────────────────────────
  {
    id: 'folio-light', name: 'Folio 라이트', scheme: 'light',
    palette: { bg: '#EEF0F4', surface: '#FFFFFF', surface2: '#F6F7F9', text: '#161A24', muted: '#5F6775', line: '#E5E7EB', accent: '#1F8A78', link: '#146954', selection: '#E2F4F0' },
  },
  {
    id: 'warm-paper', name: '따뜻한 종이', scheme: 'light',
    palette: { bg: '#F3EEE5', surface: '#FFFCF6', surface2: '#F8F2E8', text: '#2B231D', line: '#E5DACA', accent: '#B4532A', selection: '#F6E3D3' },
    swatches: ['#B4532A', '#8A6A2F', '#5E7D4B', '#3F6E8C', '#8B4F7A'],
  },
  {
    id: 'clear-sky', name: '맑은 하늘', scheme: 'light',
    palette: { bg: '#ECF1F7', surface: '#FFFFFF', surface2: '#F4F7FB', text: '#122033', line: '#D9E2ED', accent: '#2C64C8', selection: '#E1EBFA' },
  },
  {
    id: 'dune', name: '모래 언덕', scheme: 'light',
    palette: { bg: '#EDE2D6', surface: '#FAF6F1', surface2: '#F3EBE1', text: '#2E1F17', line: '#DCCAB6', accent: '#9C6644', link: '#7A4A2C', selection: '#EAD8C5' },
    swatches: ['#2E1F17', '#5A3A29', '#9C6644', '#C89F7A', '#EDE2D6', '#FAF6F1'],
  },
  {
    id: 'contrast-light', name: '고대비 라이트', scheme: 'light', highContrast: true,
    palette: { bg: '#FFFFFF', surface: '#FFFFFF', surface2: '#F2F2F2', text: '#000000', muted: '#2B2B2B', line: '#3A3A3A', accent: '#0038B8', selection: '#D6E2FF' },
  },
  // ── 어두움 ─────────────────────────────
  {
    id: 'folio-dark', name: 'Folio 다크', scheme: 'dark',
    palette: { bg: '#0E1117', surface: '#171B23', surface2: '#1E232D', text: '#E8EBF0', muted: '#9AA3B2', line: '#2A303B', accent: '#3CC2AA', link: '#5ED3BE', selection: '#16332E' },
  },
  {
    id: 'lounge', name: '라운지', scheme: 'dark',
    palette: { bg: '#1C1D21', surface: '#2A2C31', surface2: '#313339', text: '#EDEFF2', line: '#3A3C43', accent: '#7078EA', selection: '#383B55' },
  },
  {
    id: 'harbor', name: '항구의 밤', scheme: 'dark',
    palette: { bg: '#1D272C', surface: '#25333A', surface2: '#2C3C44', text: '#E1E9EB', line: '#36474F', accent: '#58B7C2', selection: '#2C4B52' },
  },
  {
    id: 'violet-night', name: '보랏빛 밤', scheme: 'dark',
    palette: { bg: '#222433', surface: '#2A2D40', surface2: '#31354B', text: '#DCDFF0', line: '#3B3F58', accent: '#AE90F2', link: '#8FC3F0', selection: '#3E3A60' },
  },
  {
    id: 'abyss', name: '심연', scheme: 'dark',
    palette: { bg: '#0B0E19', surface: '#121729', surface2: '#181E34', text: '#CCD4E8', line: '#212A44', accent: '#6E9CF0', selection: '#1E2C50' },
  },
  {
    id: 'frost', name: '북극 서리', scheme: 'dark',
    palette: { bg: '#2A2F3A', surface: '#323946', surface2: '#3A4251', text: '#E7EBF2', line: '#454E5E', accent: '#88BED0', link: '#9FCBB0', selection: '#3D4F60' },
  },
  {
    id: 'contrast-dark', name: '고대비 다크', scheme: 'dark', highContrast: true,
    palette: { bg: '#000000', surface: '#0A0A0A', surface2: '#161616', text: '#FFFFFF', muted: '#D6D6D6', line: '#9A9A9A', accent: '#FFD23F', selection: '#3A3200' },
  },
  // ── 6색 그라데이션 팔레트(오너 요청, 어두운 색 → 밝은 색) ─────────
  {
    id: 'sunset-plum', name: '노을 보라', scheme: 'dark',
    palette: { bg: '#1B1931', surface: '#241D3C', surface2: '#2E1F45', text: '#F2DEDC', muted: '#C9A9AC', line: '#44174E', accent: '#ED9E59', link: '#E9BCB9', selection: '#662249' },
    swatches: ['#1B1931', '#44174E', '#662249', '#A34054', '#ED9E59', '#E9BCB9'],
  },
  {
    id: 'dusk-lavender', name: '새벽 라벤더', scheme: 'dark',
    palette: { bg: '#0B1B32', surface: '#0D1E4C', surface2: '#142857', text: '#EFDDE6', muted: '#B9AFC7', line: '#26415E', accent: '#C48CB3', link: '#83A6CE', selection: '#2D3A6E' },
    swatches: ['#0B1B32', '#0D1E4C', '#26415E', '#83A6CE', '#C48CB3', '#E5C9D7'],
  },
  {
    id: 'crimson-navy', name: '진홍 네이비', scheme: 'dark',
    palette: { bg: '#181A2F', surface: '#242E49', surface2: '#2C3753', text: '#F4E8E2', muted: '#B9B6C4', line: '#37415C', accent: '#FDA481', link: '#FDA481', selection: '#54162B' },
    swatches: ['#181A2F', '#242E49', '#37415C', '#FDA481', '#B4182D', '#54162B'],
  },
  {
    id: 'deep-teal', name: '청록 심해', scheme: 'dark',
    palette: { bg: '#031716', surface: '#032F30', surface2: '#063A3B', text: '#DDF0EF', muted: '#9DBFC4', line: '#274D60', accent: '#0C969C', link: '#6BA3BE', selection: '#0A5458' },
    swatches: ['#031716', '#032F30', '#0A7075', '#0C969C', '#6BA3BE', '#274D60'],
  },
  {
    id: 'moss-forest', name: '이끼 숲', scheme: 'dark',
    palette: { bg: '#0F1A14', surface: '#16241C', surface2: '#1D2E24', text: '#E4EEDD', muted: '#A7BBA2', line: '#2F4A36', accent: '#7FB07F', link: '#A7C4A0', selection: '#2A4430' },
    swatches: ['#0F1A14', '#1B2B21', '#2F4A36', '#5E8C61', '#A7C4A0', '#E4EEDD'],
  },
  {
    id: 'ember', name: '잉걸불', scheme: 'dark',
    palette: { bg: '#1A1210', surface: '#251915', surface2: '#2F201A', text: '#F6E6D8', muted: '#C9AE9B', line: '#4A2C20', accent: '#F08A4B', link: '#F5C38E', selection: '#5A2A18' },
    swatches: ['#1A1210', '#3B1F16', '#7A3420', '#C4552D', '#F08A4B', '#F5C38E'],
  },
];

/** 고를 수 있는 강조색(테마마다 따로 있는 swatches 앞에 둔다) */
export const ACCENT_PRESETS = ['#1F8A78', '#2C64C8', '#6E5BD6', '#C2417A', '#D9542C', '#C9941A', '#4E9A4A', '#5A6B82'];

export function builtinTheme(id: string): ThemeDef | undefined {
  return BUILTIN_THEMES.find((t) => t.id === id);
}
