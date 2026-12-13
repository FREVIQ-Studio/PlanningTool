// 캔버스 임시 저장. 사람이 실제로 고친 뒤에만 이 PC에 남긴다(그림을 여는 것만으로는 남기지 않는다).
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { isValidAttRef, stripScene } from './canvasCodec';
import { setAsideDraft } from '../lib/drafts';
import type { AttRef, CanvasCustomData } from './types';

const DELAY = 1000;

/** 요소가 바뀌었는지 비교할 값 */
export const sceneSign = (els: readonly ExcalidrawElement[]) => els.map((e) => `${e.id}:${e.version}:${e.versionNonce}`).join();

/** 임시 저장할 JSON. 아직 올리지 않은 그림은 담을 수 없어 빼고 장수를 알려 준다 */
export function draftScene(els: readonly ExcalidrawElement[], appState: Parameters<typeof stripScene>[1], ptFiles: Record<string, AttRef>, docId: number) {
  const keep = els.filter((e) => e.type !== 'image' || !e.fileId || e.isDeleted || ptFiles[e.fileId] || isValidAttRef((e.customData as CanvasCustomData | undefined)?.att));
  return { json: stripScene(keep, appState, ptFiles, docId).json, skippedImages: els.length - keep.length };
}

export function useCanvasAutosave(o: {
  api: ExcalidrawImperativeAPI | null; stage: RefObject<HTMLElement | null>; draftKey: string; docId: number;
  title: string; savedTitle: string | undefined; ptFiles: RefObject<Record<string, AttRef>>; onStatus: (s: string) => void;
}) {
  const now = useRef(o);
  now.current = o;
  const base = useRef<string | null>(null); // 사람이 손대기 직전(또는 마지막 저장)의 모습
  const timer = useRef(0);
  const own = useRef<string | null>(null); // 이번에 열어 쓰기 시작한 초안 키

  /** 초안 키를 쓰기 전에 부른다. 전에 남은 초안이 있으면 옮겨 두고, 옮기지 못하면 false */
  const claim = useCallback(() => {
    const key = now.current.draftKey;
    if (own.current !== key && setAsideDraft(key)) own.current = key;
    return own.current === key;
  }, []);

  const write = useCallback(() => {
    const { api, draftKey, title, savedTitle, ptFiles, docId, onStatus } = now.current;
    if (!api) return;
    const els = api.getSceneElements();
    const drawn = base.current !== null && sceneSign(els) !== base.current;
    if (!drawn && (savedTitle === undefined || title === savedTitle)) return;
    try {
      if (!claim()) throw new Error('전에 남은 초안을 옮기지 못함');
      const { json, skippedImages } = draftScene(els, api.getAppState(), ptFiles.current ?? {}, docId);
      localStorage.setItem(draftKey, JSON.stringify({ title, json, at: Date.now() }));
      onStatus(skippedImages ? `이 PC에 임시 저장됨(새 그림 ${skippedImages}장은 저장해야 남음)` : '이 PC에 임시 저장됨');
    } catch { onStatus('임시 저장 실패 — 저장(Ctrl+S)하세요'); }
  }, [claim]);
  const mark = useCallback(() => { window.clearTimeout(timer.current); timer.current = window.setTimeout(write, DELAY); }, [write]);

  // 첫 입력 직전의 모습을 기준으로 잡는다. 여는 동안 편집기가 스스로 고치는 값은 변경으로 보지 않는다.
  const { api, stage } = o;
  useEffect(() => {
    const el = stage.current;
    if (!el || !api) return;
    const first = () => { base.current ??= sceneSign(api.getSceneElements()); };
    const events = ['pointerdown', 'keydown', 'paste', 'drop'] as const;
    events.forEach((e) => el.addEventListener(e, first, true));
    return () => events.forEach((e) => el.removeEventListener(e, first, true));
  }, [api, stage]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  /** 저장을 시작할 때의 모습. 저장이 끝나면 saved에 넘긴다 */
  const snapshot = useCallback(() => sceneSign(now.current.api?.getSceneElements() ?? []), []);
  const saved = useCallback((sign: string) => {
    window.clearTimeout(timer.current);
    base.current = sign;
    if (snapshot() !== sign) mark(); // 저장하는 동안 더 고쳤다
  }, [mark, snapshot]);
  return { mark, snapshot, saved, claim };
}
