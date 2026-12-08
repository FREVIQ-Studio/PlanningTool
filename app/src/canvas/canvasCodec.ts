import type { ExcalidrawElement, ExcalidrawImageElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFileData, BinaryFiles } from '@excalidraw/excalidraw/types';
import {
  ALLOWED_APP_STATE_KEYS,
  ALLOWED_ELEMENT_TYPES,
  ATT_REF_REGEX,
  CANVAS_LIMITS,
  FORBIDDEN_ELEMENT_TYPES,
  type AttachmentStore,
  type AttRef,
  type CanvasCustomData,
  type HydratedScene,
  type PtCanvasAppState,
  type PtCanvasSceneV1,
  type StoredAttachment,
  type StripResult,
} from './types';

const encoder = new TextEncoder();

export function utf8ByteLength(str: string): number {
  return encoder.encode(str).byteLength;
}

export function isValidAttRef(value: unknown): value is AttRef {
  return typeof value === 'string' && ATT_REF_REGEX.test(value);
}

export function createEmptyCanvasJson(): string {
  const scene: PtCanvasSceneV1 = {
    pt_schema: 1,
    type: 'excalidraw',
    version: 2,
    elements: [],
    appState: { viewBackgroundColor: '#ffffff', gridSize: null },
    pt_files: {},
  };
  return JSON.stringify(scene);
}

export function createWireframeCanvasJson(): string {
  const now = Date.now();
  const frameId = 'frame-main-1920';
  const base = {
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid' as const,
    strokeWidth: 2,
    strokeStyle: 'solid' as const,
    roughness: 0,
    opacity: 100,
    groupIds: [] as string[],
    frameId: null as string | null,
    roundness: null,
    seed: 101,
    version: 1,
    versionNonce: 101,
    isDeleted: false,
    boundElements: null,
    updated: now,
    link: null,
    locked: false,
  };
  const elements = [
    { ...base, id: frameId, type: 'frame', x: 0, y: 0, width: 1280, height: 720, name: 'UI 와이어프레임 (1280×720)' },
    { ...base, id: 'wf-header', type: 'rectangle', x: 24, y: 24, width: 1232, height: 64, frameId, backgroundColor: '#eef0f4', roundness: { type: 3 } },
    { ...base, id: 'wf-title', type: 'text', x: 48, y: 42, width: 240, height: 28, frameId, text: '화면 제목 (와이어프레임)', originalText: '화면 제목 (와이어프레임)', fontSize: 20, fontFamily: 5, textAlign: 'left', verticalAlign: 'top', lineHeight: 1.25, containerId: null, autoResize: true },
    { ...base, id: 'wf-sidebar', type: 'rectangle', x: 24, y: 108, width: 240, height: 588, frameId, backgroundColor: '#f6f7f9', roundness: { type: 3 } },
    { ...base, id: 'wf-content', type: 'rectangle', x: 284, y: 108, width: 972, height: 588, frameId, backgroundColor: '#ffffff', roundness: { type: 3 } },
  ] as unknown as ExcalidrawElement[];
  const scene: PtCanvasSceneV1 = {
    pt_schema: 1,
    type: 'excalidraw',
    version: 2,
    elements,
    appState: { viewBackgroundColor: '#ffffff', gridSize: null },
    pt_files: {},
  };
  return JSON.stringify(scene);
}

export async function syncAndReuploadImages(
  elements: readonly ExcalidrawElement[],
  files: BinaryFiles,
  currentDocId: number,
  existingPtFiles: Record<string, AttRef>,
  store: AttachmentStore,
): Promise<{
  elements: ExcalidrawElement[];
  ptFiles: Record<string, AttRef>;
  reuploadedCount: number;
  newlyUploadedCount: number;
}> {
  const nextPtFiles: Record<string, AttRef> = { ...existingPtFiles };
  let reuploadedCount = 0;
  let newlyUploadedCount = 0;
  const nextElements: ExcalidrawElement[] = [];

  for (const el of elements) {
    if (el.isDeleted || el.type !== 'image' || !el.fileId) {
      nextElements.push(el);
      continue;
    }

    const imgEl = el as ExcalidrawImageElement;
    const fileId = imgEl.fileId;
    if (!fileId) {
      nextElements.push(el);
      continue;
    }
    const custom = (imgEl.customData ?? {}) as CanvasCustomData;
    const existingRef = nextPtFiles[fileId] ?? (isValidAttRef(custom.att) ? custom.att : undefined);
    const refOwnerDocId = existingRef ? store.getDocId(existingRef) : null;
    const declaredDocId = typeof custom.docId === 'number' ? custom.docId : refOwnerDocId;

    const belongsToCurrentDoc =
      existingRef !== undefined &&
      declaredDocId === currentDocId &&
      (refOwnerDocId === null || refOwnerDocId === currentDocId);

    if (belongsToCurrentDoc) {
      nextPtFiles[fileId] = existingRef;
      nextElements.push({
        ...imgEl,
        customData: { ...custom, att: existingRef, docId: currentDocId },
      });
      continue;
    }

    const binaryFile = files[fileId];
    let dataURL: BinaryFileData['dataURL'];
    let mimeType: BinaryFileData['mimeType'];

    if (binaryFile?.dataURL) {
      dataURL = binaryFile.dataURL;
      mimeType = binaryFile.mimeType;
    } else if (existingRef) {
      const downloaded = await store.download(existingRef);
      dataURL = downloaded.dataURL;
      mimeType = downloaded.mimeType;
    } else {
      throw new Error(`이미지 파일 데이터를 찾을 수 없습니다 (fileId=${fileId})`);
    }

    const uploaded = await store.upload(currentDocId, dataURL, mimeType);
    nextPtFiles[fileId] = uploaded.attRef;

    if (existingRef && declaredDocId !== null && declaredDocId !== currentDocId) {
      reuploadedCount += 1;
    } else {
      newlyUploadedCount += 1;
    }

    nextElements.push({
      ...imgEl,
      customData: { ...custom, att: uploaded.attRef, docId: currentDocId },
    });
  }

  return {
    elements: nextElements,
    ptFiles: nextPtFiles,
    reuploadedCount,
    newlyUploadedCount,
  };
}

export function stripScene(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  ptFiles: Record<string, AttRef>,
  currentDocId?: number,
): StripResult {
  let removedDeletedCount = 0;
  const liveElements: ExcalidrawElement[] = [];
  const usedFileIds = new Set<string>();

  for (const el of elements) {
    if (el.isDeleted) {
      removedDeletedCount += 1;
      continue;
    }
    if (FORBIDDEN_ELEMENT_TYPES.has(el.type) || !ALLOWED_ELEMENT_TYPES.has(el.type)) {
      throw new Error(`허용되지 않은 캔버스 요소 유형입니다: ${el.type}`);
    }

    if (el.type === 'image' && el.fileId) {
      usedFileIds.add(el.fileId);
      const custom = (el.customData ?? {}) as CanvasCustomData;
      const ref = ptFiles[el.fileId] ?? (isValidAttRef(custom.att) ? custom.att : undefined);
      if (!ref || !isValidAttRef(ref)) {
        throw new Error(`이미지 요소에 유효한 att:<uuid> 참조가 없습니다 (fileId=${el.fileId})`);
      }
      liveElements.push({
        ...el,
        customData: {
          ...custom,
          att: ref,
          ...(currentDocId !== undefined ? { docId: currentDocId } : {}),
        },
      });
    } else {
      liveElements.push(el);
    }
  }

  if (liveElements.length > CANVAS_LIMITS.maxElements) {
    throw new Error(`요소 수 상한(${CANVAS_LIMITS.maxElements})을 초과했습니다: ${liveElements.length}`);
  }

  const cleanPtFiles: Record<string, AttRef> = {};
  for (const fileId of usedFileIds) {
    const el = liveElements.find((e) => e.type === 'image' && e.fileId === fileId) as
      | ExcalidrawImageElement
      | undefined;
    const customAtt = (el?.customData as CanvasCustomData | undefined)?.att;
    const ref = ptFiles[fileId] ?? customAtt;
    if (!ref || !isValidAttRef(ref)) {
      throw new Error(`pt_files 항목이 유효한 att:<uuid> 형식이 아닙니다 (fileId=${fileId})`);
    }
    cleanPtFiles[fileId] = ref;
  }

  const fileIds = Object.keys(cleanPtFiles);
  if (fileIds.length > CANVAS_LIMITS.maxFiles) {
    throw new Error(`캔버스 이미지 상한(${CANVAS_LIMITS.maxFiles}장)을 초과했습니다: ${fileIds.length}`);
  }

  const removedUnusedFilesCount = Math.max(0, Object.keys(ptFiles).length - fileIds.length);

  const cleanAppState: PtCanvasAppState = {
    viewBackgroundColor:
      typeof appState.viewBackgroundColor === 'string' ? appState.viewBackgroundColor : '#ffffff',
    gridSize: typeof appState.gridSize === 'number' ? appState.gridSize : null,
  };

  for (const key of Object.keys(cleanAppState)) {
    if (!(ALLOWED_APP_STATE_KEYS as readonly string[]).includes(key)) {
      delete (cleanAppState as unknown as Record<string, unknown>)[key];
    }
  }

  const scene: PtCanvasSceneV1 = {
    pt_schema: 1,
    type: 'excalidraw',
    version: 2,
    elements: liveElements,
    appState: cleanAppState,
    pt_files: cleanPtFiles,
  };

  const json = JSON.stringify(scene);

  if (/data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,/i.test(json)) {
    throw new Error('캔버스 장면 JSON에 data URL이 포함되어 있습니다 (strip 실패)');
  }

  const byteLength = utf8ByteLength(json);
  if (byteLength > CANVAS_LIMITS.maxSceneBytes) {
    throw new Error(
      `캔버스 장면 크기 상한(${CANVAS_LIMITS.maxSceneBytes}B)을 초과했습니다: ${byteLength}B`,
    );
  }

  return {
    scene,
    json,
    byteLength,
    removedDeletedCount,
    removedUnusedFilesCount,
  };
}

export function parseCanvasSceneMeta(json: string): { elementCount: number; fileCount: number; schema: number } {
  try {
    const parsed = JSON.parse(json) as Partial<PtCanvasSceneV1>;
    return {
      schema: parsed.pt_schema ?? 0,
      elementCount: Array.isArray(parsed.elements) ? parsed.elements.filter((e) => !e.isDeleted).length : 0,
      fileCount: parsed.pt_files ? Object.keys(parsed.pt_files).length : 0,
    };
  } catch {
    return { schema: 0, elementCount: 0, fileCount: 0 };
  }
}

export async function hydrateScene(
  json: string,
  store: AttachmentStore,
): Promise<HydratedScene> {
  const parsed = JSON.parse(json) as Partial<PtCanvasSceneV1>;
  if (parsed.pt_schema !== 1) {
    throw new Error(`지원하지 않는 캔버스 스키마 버전입니다: ${String(parsed.pt_schema)}`);
  }
  return hydrateSceneV1(parsed as PtCanvasSceneV1, store);
}

async function hydrateSceneV1(
  scene: PtCanvasSceneV1,
  store: AttachmentStore,
): Promise<HydratedScene> {
  const ptFiles = scene.pt_files ?? {};
  const entries = Object.entries(ptFiles);
  if (entries.length > CANVAS_LIMITS.maxFiles) {
    throw new Error(`캔버스 이미지 상한(${CANVAS_LIMITS.maxFiles}장) 초과: ${entries.length}`);
  }

  const files: BinaryFiles = {};
  let totalImageBytes = 0;

  for (const [fileId, attRef] of entries) {
    if (!isValidAttRef(attRef)) {
      throw new Error(`유효하지 않은 att 참조: ${attRef}`);
    }
    const stored = await store.download(attRef);
    totalImageBytes += stored.byteLength;
    if (totalImageBytes > CANVAS_LIMITS.maxTotalImageBytes) {
      throw new Error(`캔버스 이미지 총 용량 상한(30MiB) 초과: ${totalImageBytes}B`);
    }
    files[fileId] = {
      id: fileId as BinaryFileData['id'],
      mimeType: stored.mimeType,
      dataURL: stored.dataURL,
      created: stored.created,
      lastRetrieved: Date.now(),
    };
  }

  const appState: Partial<AppState> = {
    viewBackgroundColor: scene.appState?.viewBackgroundColor ?? '#ffffff',
    gridSize: scene.appState?.gridSize ?? undefined,
  };

  return {
    elements: scene.elements ?? [],
    appState,
    files,
    ptFiles: { ...ptFiles },
  };
}

export function extractSearchText(elements: readonly ExcalidrawElement[]): string {
  const chunks: string[] = [];
  for (const el of elements) {
    if (el.isDeleted) continue;
    if (el.type === 'text' && 'text' in el && typeof el.text === 'string') {
      const trimmed = el.text.trim();
      if (trimmed) chunks.push(trimmed);
    } else if (el.type === 'frame' && 'name' in el && typeof el.name === 'string') {
      const trimmed = el.name.trim();
      if (trimmed) chunks.push(trimmed);
    }
  }
  return chunks.join('\n');
}

export class MemoryAttachmentStore implements AttachmentStore {
  private readonly items = new Map<AttRef, StoredAttachment>();
  private seq = 0;

  async upload(
    docId: number,
    dataURL: BinaryFileData['dataURL'],
    mimeType: BinaryFileData['mimeType'],
  ): Promise<StoredAttachment> {
    const uuid =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `00000000-0000-4000-8000-${String(++this.seq).padStart(12, '0')}`;
    const attRef: AttRef = `att:${uuid}`;
    const record: StoredAttachment = {
      attRef,
      docId,
      mimeType,
      dataURL,
      byteLength: utf8ByteLength(dataURL),
      created: Date.now(),
    };
    this.items.set(attRef, record);
    return record;
  }

  async download(attRef: AttRef): Promise<StoredAttachment> {
    const item = this.items.get(attRef);
    if (!item) throw new Error(`첨부를 찾을 수 없습니다: ${attRef}`);
    return item;
  }

  getDocId(attRef: AttRef): number | null {
    return this.items.get(attRef)?.docId ?? null;
  }

  listByDoc(docId: number): StoredAttachment[] {
    return [...this.items.values()].filter((x) => x.docId === docId);
  }
}
