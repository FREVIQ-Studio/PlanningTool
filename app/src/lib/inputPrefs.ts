// v0.3.4 제스처·단축키 설정. 설정 화면, 도움말(?), 실제 입력 처리가 모두 이 파일을 출처로 쓴다.
// 저장 위치: 이 PC의 localStorage(사용자별 키). 터치패드 민감도·마우스 버튼처럼 기기에 딸린 설정이라
// 계정(서버)이 아니라 PC마다 둔다. 서버 마이그레이션도 필요 없다.
import { useSyncExternalStore } from 'react';

// ── 단축키 ───────────────────────────────────────────────────
export type KeyAction = 'back' | 'forward' | 'palette' | 'refresh' | 'help' | 'quickBug';

export const KEY_ACTIONS: { action: KeyAction; label: string }[] = [
  { action: 'back', label: '뒤로' },
  { action: 'forward', label: '앞으로' },
  { action: 'palette', label: '검색 · 명령 팔레트' },
  { action: 'refresh', label: '새로 고침' },
  { action: 'help', label: '단축키·제스처 도움말' },
  // v0.4.0: Windows 전역 단축키. 다른 프로그램을 쓰는 중에도 빠른 버그 신고 창을 연다.
  { action: 'quickBug', label: '빠른 버그 신고 (Windows 전체)' },
];

// "Ctrl+Shift+K", "Alt+ArrowLeft", "F5" 형식. 수정 키 순서는 Ctrl, Alt, Shift.
export function comboFromEvent(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string | null {
  const key = event.key;
  if (!key || ['Control', 'Alt', 'Shift', 'Meta', 'Process', 'Dead', 'Unidentified', 'HangulMode', 'HanjaMode'].includes(key)) return null;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  // ?처럼 Shift로 만드는 글자는 글자 자체로 본다
  if (event.shiftKey && (key.length > 1 || /[a-z]/i.test(key))) parts.push('Shift');
  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join('+');
}

export function matchesCombo(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, combos: string[]): boolean {
  const combo = comboFromEvent(event);
  return !!combo && combos.includes(combo);
}

const KEY_LABEL: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', ' ': 'Space' };
export function comboLabel(combo: string): string {
  return combo.split('+').map((p) => KEY_LABEL[p] ?? p).join(' + ');
}
// 버튼 제목처럼 짧게: "Alt+←"
export function comboShort(combo: string): string {
  return combo.split('+').map((p) => KEY_LABEL[p] ?? p).join('+');
}

// 바꿀 수 없는 키: 편집·복사·저장 등 기본 동작, 다른 화면이 쓰는 키
export const RESERVED_COMBOS: Record<string, string> = {
  Escape: '닫기', Enter: '확인', Tab: '포커스 이동', 'Shift+Tab': '포커스 이동', 'Ctrl+Enter': '사유 입력 확인',
  'Ctrl+C': '복사', 'Ctrl+V': '붙여 넣기', 'Ctrl+X': '잘라 내기', 'Ctrl+Z': '실행 취소', 'Ctrl+Y': '다시 실행',
  'Ctrl+Shift+Z': '다시 실행', 'Ctrl+Shift+S': '기획서 저장 후 확정', 'Ctrl+A': '모두 선택', 'Ctrl+S': '저장', 'Ctrl+F': '찾기', 'Ctrl+B': '굵게', 'Ctrl+I': '기울임',
  'Ctrl+U': '밑줄', 'Ctrl+1': '홈', 'Ctrl+2': '빌드', 'Ctrl+3': '기획서', 'Ctrl+4': '보드', 'Ctrl+5': '캘린더', 'Ctrl+6': '이력',
  ArrowLeft: '커서 이동', ArrowRight: '커서 이동', ArrowUp: '커서 이동', ArrowDown: '커서 이동', Backspace: '지우기', Delete: '지우기',
  ' ': '띄어쓰기', '/': '블록 메뉴',
};

// ── 마우스 제스처(오른쪽 버튼을 누른 채 끌기) ──────────────────
export type GestureDir = 'L' | 'R' | 'U' | 'D';
export type GestureAction = 'back' | 'forward' | 'top' | 'bottom' | 'close' | 'refresh' | 'palette' | 'home' | 'none';

export const GESTURE_ACTIONS: { action: GestureAction; label: string }[] = [
  { action: 'back', label: '뒤로' },
  { action: 'forward', label: '앞으로' },
  { action: 'top', label: '맨 위로' },
  { action: 'bottom', label: '맨 아래로' },
  { action: 'close', label: '열린 창·메뉴 닫기' },
  { action: 'refresh', label: '새로 고침' },
  { action: 'palette', label: '검색 열기' },
  { action: 'home', label: '홈으로' },
  { action: 'none', label: '동작 안 함' },
];
export const GESTURE_ACTION_LABEL = Object.fromEntries(GESTURE_ACTIONS.map((a) => [a.action, a.label])) as Record<GestureAction, string>;

// 설정 화면에 보이는 방향 조합(이 밖의 모양은 인식하지 않는다)
export const GESTURE_PATTERNS = ['L', 'R', 'U', 'D', 'DR', 'UD', 'DU', 'UL', 'UR', 'DL', 'LR', 'RL'] as const;
export type GesturePattern = typeof GESTURE_PATTERNS[number];

const ARROW: Record<GestureDir, string> = { L: '←', R: '→', U: '↑', D: '↓' };
export const patternLabel = (pattern: string) => [...pattern].map((d) => ARROW[d as GestureDir] ?? d).join('');

export const DEFAULT_GESTURES: Record<GesturePattern, GestureAction> = {
  L: 'back', R: 'forward', U: 'top', D: 'bottom', DR: 'close', UD: 'refresh',
  DU: 'none', UL: 'none', UR: 'none', DL: 'none', LR: 'none', RL: 'none',
};

// ── 전체 설정 ────────────────────────────────────────────────
export interface InputPrefs {
  keys: Record<KeyAction, string[]>;
  keysEnabled: Record<KeyAction, boolean>;
  tabKeys: boolean;           // Ctrl+1~6 화면 이동
  mouseButtons: boolean;      // 마우스 뒤로·앞로 버튼
  swipe: boolean;             // 터치패드 두 손가락 좌우 스와이프
  swipeThreshold: number;     // 스와이프 이동 거리(px). 작을수록 민감
  gestures: boolean;          // 오른쪽 버튼 드래그 제스처
  gestureMinDistance: number; // 한 방향으로 인식할 최소 이동(px)
  gestureTrail: boolean;      // 그리는 동안 궤적·동작 이름 표시
  gestureMap: Record<GesturePattern, GestureAction>;
}

export const SWIPE_RANGE = { min: 60, max: 400, step: 20 } as const;
export const GESTURE_DISTANCE_RANGE = { min: 15, max: 120, step: 5 } as const;

export const DEFAULT_INPUT_PREFS: InputPrefs = {
  keys: { back: ['Alt+ArrowLeft'], forward: ['Alt+ArrowRight'], palette: ['Ctrl+K'], refresh: ['F5'], help: ['F1', '?'], quickBug: ['Ctrl+Alt+N'] },
  keysEnabled: { back: true, forward: true, palette: true, refresh: true, help: true, quickBug: true },
  tabKeys: true,
  mouseButtons: true,
  swipe: true,
  swipeThreshold: 160,
  gestures: true,
  gestureMinDistance: 30,
  gestureTrail: true,
  gestureMap: { ...DEFAULT_GESTURES },
};

const clamp = (n: unknown, r: { min: number; max: number }, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(r.max, Math.max(r.min, Math.round(n))) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

// 저장 값이 일부만 있거나 잘못돼도 기본값으로 채운다
export function normalizeInputPrefs(raw: unknown): InputPrefs {
  const o = raw && typeof raw === 'object' ? raw as Partial<Record<keyof InputPrefs, unknown>> : {};
  const d = DEFAULT_INPUT_PREFS;
  const keys = {} as InputPrefs['keys'];
  const keysEnabled = {} as InputPrefs['keysEnabled'];
  const rawKeys = (o.keys && typeof o.keys === 'object' ? o.keys : {}) as Record<string, unknown>;
  const rawOn = (o.keysEnabled && typeof o.keysEnabled === 'object' ? o.keysEnabled : {}) as Record<string, unknown>;
  for (const { action } of KEY_ACTIONS) {
    const list = rawKeys[action];
    keys[action] = Array.isArray(list) && list.length && list.every((k) => typeof k === 'string' && k.length <= 40)
      ? [...new Set(list as string[])].slice(0, 3) : [...d.keys[action]];
    keysEnabled[action] = bool(rawOn[action], true);
  }
  const rawMap = (o.gestureMap && typeof o.gestureMap === 'object' ? o.gestureMap : {}) as Record<string, unknown>;
  const valid = new Set(GESTURE_ACTIONS.map((a) => a.action));
  const gestureMap = {} as InputPrefs['gestureMap'];
  for (const p of GESTURE_PATTERNS) {
    const v = rawMap[p];
    gestureMap[p] = typeof v === 'string' && valid.has(v as GestureAction) ? v as GestureAction : d.gestureMap[p];
  }
  return {
    keys, keysEnabled,
    tabKeys: bool(o.tabKeys, d.tabKeys),
    mouseButtons: bool(o.mouseButtons, d.mouseButtons),
    swipe: bool(o.swipe, d.swipe),
    swipeThreshold: clamp(o.swipeThreshold, SWIPE_RANGE, d.swipeThreshold),
    gestures: bool(o.gestures, d.gestures),
    gestureMinDistance: clamp(o.gestureMinDistance, GESTURE_DISTANCE_RANGE, d.gestureMinDistance),
    gestureTrail: bool(o.gestureTrail, d.gestureTrail),
    gestureMap,
  };
}

// 새 단축키가 쓸 수 있는지 본다. 문제가 있으면 이유를 돌려준다.
export function keyConflict(prefs: InputPrefs, action: KeyAction, combo: string): string | null {
  const reserved = RESERVED_COMBOS[combo];
  if (reserved) return `${comboLabel(combo)}는 "${reserved}"에 쓰는 키라 바꿀 수 없습니다.`;
  if (action === 'quickBug' && !/^(Ctrl|Alt)\+/.test(combo)) return '전역 단축키는 다른 프로그램과 겹치지 않도록 Ctrl 또는 Alt를 함께 누르세요.';
  const plain = !/^(Ctrl|Alt)\+/.test(combo) && !/^F([1-9]|1[0-2])$/.test(combo);
  if (plain && combo !== '?') return '글자 입력과 겹치지 않도록 Ctrl·Alt를 함께 누르거나 F1~F12를 쓰세요.';
  for (const { action: other, label } of KEY_ACTIONS) {
    if (other !== action && prefs.keys[other].includes(combo)) return `${comboLabel(combo)}는 이미 "${label}"에 쓰고 있습니다.`;
  }
  return null;
}

// ── 저장소 ──────────────────────────────────────────────────
const storageKey = (uid: string | null) => `pt-input-prefs:${uid ?? 'anon'}`;
let currentUid: string | null = null;
let current: InputPrefs = DEFAULT_INPUT_PREFS;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function read(uid: string | null): InputPrefs {
  try {
    const raw = localStorage.getItem(storageKey(uid));
    return raw ? normalizeInputPrefs(JSON.parse(raw)) : DEFAULT_INPUT_PREFS;
  } catch { return DEFAULT_INPUT_PREFS; }
}

export function setInputPrefsUser(uid: string | null) {
  if (uid === currentUid) return;
  currentUid = uid;
  current = read(uid);
  emit();
}

export function getInputPrefs(): InputPrefs { return current; }

export function saveInputPrefs(next: InputPrefs) {
  current = normalizeInputPrefs(next);
  try { localStorage.setItem(storageKey(currentUid), JSON.stringify(current)); } catch { /* 이번 실행 동안만 적용 */ }
  emit();
}

export function resetInputPrefs() { saveInputPrefs(DEFAULT_INPUT_PREFS); }

export function subscribeInputPrefs(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useInputPrefs(): InputPrefs {
  return useSyncExternalStore(subscribeInputPrefs, getInputPrefs, getInputPrefs);
}

// ── 도움말 목록(설정과 같은 출처) ─────────────────────────────
export function shortcutGroups(p: InputPrefs): { title: string; rows: [keys: string, what: string][] }[] {
  const keys = (a: KeyAction) => p.keysEnabled[a] ? p.keys[a].map(comboLabel).join(' / ') : '';
  const gestureRows: [string, string][] = p.gestures
    ? GESTURE_PATTERNS.filter((g) => p.gestureMap[g] !== 'none').map((g) => [`오른쪽 버튼 끌기 ${patternLabel(g)}`, GESTURE_ACTION_LABEL[p.gestureMap[g]]])
    : [];
  const nav: [string, string][] = [];
  if (keys('back') || keys('forward')) nav.push([[keys('back'), keys('forward')].filter(Boolean).join(' / '), '뒤로 · 앞으로 (편집 중인 입력칸·편집기·캔버스에서는 동작하지 않음)']);
  if (p.mouseButtons) nav.push(['마우스 뒤로 / 앞으로 버튼', '뒤로 / 앞으로']);
  if (p.swipe) nav.push(['터치패드 두 손가락 오른쪽 / 왼쪽 스와이프', '뒤로 / 앞으로 (가로 스크롤 영역·편집기·캔버스 위에서는 동작하지 않음)']);
  nav.push(['상단 ← → 버튼', '뒤로 / 앞으로 (더 갈 곳이 없으면 흐리게 표시)']);
  if (p.tabKeys) nav.push(['Ctrl + 1 ~ 6', '홈 · 빌드 · 기획서 · 보드 · 캘린더 · 이력']);
  const general: [string, string][] = [];
  if (keys('palette')) general.push([keys('palette'), '검색 · 공유 코드로 열기']);
  if (keys('refresh')) general.push([keys('refresh'), '새로 고침']);
  general.push(['Esc', '열린 창 · 메뉴 · 알림 · 검색 닫기']);
  if (keys('help')) general.push([keys('help'), '이 도움말']);
  return [
    ...(gestureRows.length ? [{ title: '마우스 제스처 (오른쪽 버튼을 누른 채 끌기, 캔버스 제외)', rows: gestureRows }] : []),
    { title: '화면 이동', rows: nav },
    { title: '일반', rows: general },
    { title: '편집', rows: [['/', '블록 편집기에서 블록 메뉴 열기'], ['Ctrl + Shift + S', '기획서 편집: 저장 후 확정'], ['Ctrl + Enter', '사유 입력 창에서 확인']] },
  ];
}
