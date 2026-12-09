// 캔버스 검사·요약·비교 (docs/DESIGN-ai-cli.md 7.4). 규칙은 앱의 canvasCodec·canvas/types를 그대로 쓴다.
import { stripScene, isValidAttRef } from '../../../app/src/canvas/canvasCodec';
import { CANVAS_LIMITS } from '../../../app/src/canvas/types';
import { PtError } from '../core/errors';

export interface CanvasFile {
  pt?: { doc: number; base_rev: number; server: string; title?: string };
  [k: string]: unknown;
}

type El = { id: string; type: string; isDeleted?: boolean; version?: number; text?: string; x?: number; y?: number; width?: number; height?: number; [k: string]: unknown };

export function parseScene(json: string): { scene: Record<string, unknown>; pt?: CanvasFile['pt'] } {
  let v: CanvasFile;
  try { v = JSON.parse(json); } catch { throw new PtError('INVALID', '캔버스 파일이 JSON이 아닙니다.'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new PtError('INVALID', '캔버스 JSON은 객체여야 합니다.');
  const { pt, ...scene } = v;
  return { scene, pt };
}

// 앱과 같은 규칙으로 정리·검사한다. 통과하면 저장할 JSON을 돌려준다.
export function validateScene(scene: Record<string, unknown>, docId?: number): { json: string; bytes: number; warnings: string[] } {
  const warnings: string[] = [];
  if (scene.type !== 'excalidraw') throw new PtError('INVALID', 'type이 "excalidraw"여야 합니다.');
  if (!Array.isArray(scene.elements)) throw new PtError('INVALID', 'elements 배열이 없습니다.');
  const files = (scene.pt_files ?? {}) as Record<string, string>;
  if (scene.files && Object.keys(scene.files as object).length) warnings.push('files(이미지 원본)는 저장하지 않습니다. pt attach upload 후 att: 참조를 pt_files에 넣으세요.');
  for (const [k, ref] of Object.entries(files)) if (!isValidAttRef(ref)) throw new PtError('INVALID', `pt_files.${k}가 att:<uuid> 형식이 아닙니다.`);
  try {
    const r = stripScene(scene.elements as never, (scene.appState ?? {}) as never, files as never, docId);
    if (r.removedDeletedCount) warnings.push(`삭제 표시된 요소 ${r.removedDeletedCount}개를 뺐습니다.`);
    if (r.removedUnusedFilesCount) warnings.push(`쓰지 않는 이미지 참조 ${r.removedUnusedFilesCount}개를 뺐습니다.`);
    return { json: r.json, bytes: r.byteLength, warnings };
  } catch (e) {
    throw new PtError('INVALID', (e as Error).message, { details: { limits: CANVAS_LIMITS } });
  }
}

export function summarize(json: string) {
  const { scene } = parseScene(json);
  const els = ((scene.elements ?? []) as El[]).filter((e) => !e.isDeleted);
  const byType: Record<string, number> = {};
  for (const e of els) byType[e.type] = (byType[e.type] ?? 0) + 1;
  const texts = els.filter((e) => e.type === 'text' && typeof e.text === 'string').map((e) => ({ id: e.id, text: String(e.text).slice(0, 200) }));
  return { element_count: els.length, by_type: byType, image_count: Object.keys((scene.pt_files ?? {}) as object).length, texts: texts.slice(0, 200), bytes: Buffer.byteLength(json) };
}

const SKIP = new Set(['version', 'versionNonce', 'updated', 'seed', 'index']);

export function diffScenes(aJson: string, bJson: string) {
  const a = new Map(((parseScene(aJson).scene.elements ?? []) as El[]).filter((e) => !e.isDeleted).map((e) => [e.id, e]));
  const b = new Map(((parseScene(bJson).scene.elements ?? []) as El[]).filter((e) => !e.isDeleted).map((e) => [e.id, e]));
  const brief = (e: El) => ({ id: e.id, type: e.type, ...(e.text ? { text: String(e.text).slice(0, 120) } : {}) });
  const added = [...b.values()].filter((e) => !a.has(e.id)).map(brief);
  const removed = [...a.values()].filter((e) => !b.has(e.id)).map(brief);
  const changed: Array<{ id: string; type: string; fields: string[] }> = [];
  for (const [id, x] of a) {
    const y = b.get(id);
    if (!y) continue;
    const fields = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !SKIP.has(k) && JSON.stringify(x[k]) !== JSON.stringify(y[k]));
    if (fields.length) changed.push({ id, type: y.type, fields });
  }
  return { added, removed, changed, summary: { added: added.length, removed: removed.length, changed: changed.length } };
}
