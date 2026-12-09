// v0.5.4 화면 배율: Ctrl+휠, Ctrl+=/-, Ctrl+0(100%).
// 데스크톱은 웹뷰 배율(setZoom)을 바꾸고, 브라우저 실행(web:dev)은 문서 zoom으로 흉내 낸다. 배율은 이 PC에 기억한다.
// 자체 Ctrl+휠·확대 단축키가 있는 곳은 건드리지 않는다:
//  - 캔버스(Excalidraw): 캔버스 위 Ctrl+휠은 캔버스 확대. 캔버스가 화면에 있으면 Ctrl+=/-/0도 캔버스에 맡긴다.
//  - HTML 미리보기 창(.hp-dialog): 창 안에서는 미리보기 본문 배율만 바꾼다(HtmlPreview가 처리).
import { isTauri } from '../lib/native';
import './zoom.css';

export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;
const KEY = 'app-zoom';
const OWN_WHEEL = '.excalidraw, .hp-dialog, [data-own-ctrl-wheel]';

export const clampZoom = (z: number) => (Number.isFinite(z) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100)) : 1);

/** 다음 배율 단계. 단계 사이 값이면 그 방향의 가장 가까운 단계로 간다. */
export function stepZoom(cur: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > cur + 0.001) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001) ?? ZOOM_MIN;
}

export type ZoomKey = 'in' | 'out' | 'reset';
export function zoomKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey'>): ZoomKey | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') return 'in';
  if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') return 'out';
  if (e.key === '0' || e.code === 'Numpad0') return 'reset';
  return null;
}

/** 터치패드 핀치처럼 작은 delta가 여러 번 오면 모아서 한 단계로. 한 번에 한 단계까지만. */
export function wheelStepper(threshold = 40) {
  let acc = 0;
  let last = 0;
  return (deltaY: number, deltaMode: number, t: number): 1 | -1 | 0 => {
    if (t - last > 400) acc = 0;
    last = t;
    acc += deltaMode === 0 ? deltaY : deltaY * 40;
    if (Math.abs(acc) < threshold) return 0;
    const dir = acc < 0 ? 1 : -1;
    acc = 0;
    return dir;
  };
}

export function loadZoom(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): number {
  try { return clampZoom(Number(storage?.getItem(KEY) ?? '1')); } catch { return 1; }
}
function safeStorage(): Storage | undefined {
  try { return window.localStorage; } catch { return undefined; }
}

let current = 1;
let pop: HTMLDivElement | null = null;
let popTimer: ReturnType<typeof setTimeout> | undefined;

/** "110%" 같은 배율을 잠깐 보인다 (앱·미리보기 공용) */
export function showZoomPop(z: number, label = '') {
  if (typeof document === 'undefined') return;
  if (!pop) {
    pop = document.createElement('div');
    pop.className = 'v054-zoom-pop';
    pop.setAttribute('role', 'status');
    pop.setAttribute('aria-live', 'polite');
  }
  // 열린 모달(dialog) 위에도 보이도록 맨 위 레이어에 붙인다
  const host = document.querySelector('dialog[open]') ?? document.body;
  if (pop.parentElement !== host) host.append(pop);
  pop.textContent = `${label}${Math.round(z * 100)}%`;
  pop.classList.add('on');
  clearTimeout(popTimer);
  popTimer = setTimeout(() => pop?.classList.remove('on'), 1100);
}

async function apply(z: number) {
  if (isTauri) {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview');
    await getCurrentWebview().setZoom(z);
  } else {
    (document.documentElement.style as CSSStyleDeclaration & { zoom: string }).zoom = z === 1 ? '' : String(z);
  }
}

export function setAppZoom(z: number, show = true) {
  current = clampZoom(z);
  try { safeStorage()?.setItem(KEY, String(current)); } catch { /* 저장이 막히면 이번 실행 동안만 */ }
  void apply(current).catch(() => {});
  if (show) showZoomPop(current);
}

let started = false;
export function startAppZoom() {
  if (started || typeof window === 'undefined') return;
  started = true;
  current = loadZoom();
  if (current !== 1) void apply(current).catch(() => {});
  const step = wheelStepper();
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || e.defaultPrevented) return;
    if ((e.target as Element | null)?.closest?.(OWN_WHEEL)) return;
    e.preventDefault();
    const dir = step(e.deltaY, e.deltaMode, e.timeStamp);
    if (dir) setAppZoom(stepZoom(current, dir));
  }, { passive: false, capture: true });
  window.addEventListener('keydown', (e) => {
    const k = zoomKey(e);
    if (!k || e.defaultPrevented) return;
    const t = e.target as Element | null;
    if (t?.closest?.('.hp-dialog') || document.querySelector('.hp-dialog[open], .excalidraw')) return;
    e.preventDefault();
    setAppZoom(k === 'reset' ? 1 : stepZoom(current, k === 'in' ? 1 : -1));
  }, { capture: true });
}
