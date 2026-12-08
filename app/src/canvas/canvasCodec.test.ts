import { describe, expect, it } from 'vitest';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { BinaryFileData, BinaryFiles } from '@excalidraw/excalidraw/types';
import {
  createEmptyCanvasJson,
  createWireframeCanvasJson,
  extractSearchText,
  hydrateScene,
  MemoryAttachmentStore,
  parseCanvasSceneMeta,
  stripScene,
  syncAndReuploadImages,
} from './canvasCodec';
import { CANVAS_LIMITS, type AttRef } from './types';

const SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' as BinaryFileData['dataURL'];

function makeRect(id: string, overrides: Record<string, unknown> = {}): ExcalidrawElement {
  return {
    id, type: 'rectangle', x: 0, y: 0, width: 100, height: 60, isDeleted: false, ...overrides,
  } as unknown as ExcalidrawElement;
}

function makeText(id: string, text: string, overrides: Record<string, unknown> = {}): ExcalidrawElement {
  return {
    id, type: 'text', x: 0, y: 0, width: 120, height: 24, text, isDeleted: false, ...overrides,
  } as unknown as ExcalidrawElement;
}

function makeImage(id: string, fileId: string, customData?: Record<string, unknown>, isDeleted = false): ExcalidrawElement {
  return {
    id, type: 'image', x: 10, y: 20, width: 200, height: 100, fileId, isDeleted, customData,
  } as unknown as ExcalidrawElement;
}

describe('canvasCodec (DESIGN-v2 8.2 strip / hydrate / cross-doc paste)', () => {
  it('removes isDeleted elements, strips data URLs, filters appState, and round-trips att:<uuid>', async () => {
    const store = new MemoryAttachmentStore();
    const uploaded = await store.upload(10, SAMPLE_PNG, 'image/png');
    const elements = [
      makeRect('r1'),
      makeRect('r-deleted', { isDeleted: true }),
      makeText('t1', '한글 기획서 제목'),
      makeImage('img1', 'file-1', { att: uploaded.attRef, docId: 10 }),
    ];

    const stripped = stripScene(
      elements,
      { viewBackgroundColor: '#ffffff', gridSize: 20, zoom: { value: 1 as never }, selectedElementIds: { r1: true } },
      { 'file-1': uploaded.attRef, 'unused-file': 'att:22222222-2222-4222-8222-222222222222' },
      10,
    );

    expect(stripped.removedDeletedCount).toBe(1);
    expect(stripped.removedUnusedFilesCount).toBe(1);
    expect(stripped.scene.pt_schema).toBe(1);
    expect(stripped.scene.elements).toHaveLength(3);
    expect(Object.keys(stripped.scene.appState).sort()).toEqual(['gridSize', 'viewBackgroundColor']);
    expect(stripped.scene.pt_files).toEqual({ 'file-1': uploaded.attRef });
    expect(stripped.json).not.toContain('data:image/');

    const hydrated = await hydrateScene(stripped.json, store);
    expect(hydrated.elements).toHaveLength(3);
    expect(hydrated.files['file-1']?.dataURL).toBe(SAMPLE_PNG);
    expect(hydrated.ptFiles).toEqual({ 'file-1': uploaded.attRef });
  });

  it('rejects forbidden embeddable and iframe elements', () => {
    const embeddable = { id: 'e1', type: 'embeddable', isDeleted: false } as unknown as ExcalidrawElement;
    expect(() => stripScene([embeddable], {}, {})).toThrow(/허용되지 않은 캔버스 요소/);

    const iframe = { id: 'i1', type: 'iframe', isDeleted: false } as unknown as ExcalidrawElement;
    expect(() => stripScene([iframe], {}, {})).toThrow(/허용되지 않은 캔버스 요소/);
  });

  it('rejects embedded data URLs in element customData or text', () => {
    const poisoned = makeRect('r1', { customData: { leak: SAMPLE_PNG } });
    expect(() => stripScene([poisoned], {}, {})).toThrow(/data URL/);
  });

  it('re-uploads cross-document pasted images into the current document', async () => {
    const store = new MemoryAttachmentStore();
    const otherDocAtt = await store.upload(999, SAMPLE_PNG, 'image/png');
    const pastedEl = makeImage('img-paste', 'file-pasted', { att: otherDocAtt.attRef, docId: 999 });
    const files: BinaryFiles = {
      'file-pasted': { id: 'file-pasted' as BinaryFileData['id'], mimeType: 'image/png', dataURL: SAMPLE_PNG, created: Date.now() },
    };

    const synced = await syncAndReuploadImages([pastedEl], files, 10, {}, store);
    expect(synced.reuploadedCount).toBe(1);
    const newRef: AttRef = synced.ptFiles['file-pasted'];
    expect(newRef).not.toBe(otherDocAtt.attRef);
    expect(store.getDocId(newRef)).toBe(10);
    expect((synced.elements[0].customData as { att: string; docId: number }).att).toBe(newRef);
    expect((synced.elements[0].customData as { att: string; docId: number }).docId).toBe(10);
  });

  it('extracts only live text and frame names for search_text', () => {
    const els = [
      { id: 'f1', type: 'frame', name: '메인 HUD', isDeleted: false } as unknown as ExcalidrawElement,
      makeText('t1', '인벤토리 버튼'),
      makeText('t2', '삭제된 텍스트', { isDeleted: true }),
      makeRect('r1'),
    ];
    expect(extractSearchText(els)).toBe('메인 HUD\n인벤토리 버튼');
  });

  it('produces valid empty and wireframe templates within 3MiB limit', () => {
    expect(CANVAS_LIMITS.maxSceneBytes).toBe(3 * 1024 * 1024);
    const empty = parseCanvasSceneMeta(createEmptyCanvasJson());
    expect(empty).toEqual({ schema: 1, elementCount: 0, fileCount: 0 });
    const wf = parseCanvasSceneMeta(createWireframeCanvasJson());
    expect(wf.schema).toBe(1);
    expect(wf.elementCount).toBeGreaterThanOrEqual(5);
  });
});
