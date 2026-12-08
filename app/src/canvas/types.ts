import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFileData, BinaryFiles } from '@excalidraw/excalidraw/types';

export type AttRef = `att:${string}`;

export const ALLOWED_ELEMENT_TYPES = new Set<string>([
  'rectangle',
  'ellipse',
  'diamond',
  'arrow',
  'line',
  'freedraw',
  'text',
  'image',
  'frame',
]);

export const FORBIDDEN_ELEMENT_TYPES = new Set<string>([
  'embeddable',
  'iframe',
  'magicframe',
]);

export const ALLOWED_APP_STATE_KEYS = ['viewBackgroundColor', 'gridSize'] as const;
export type AllowedAppStateKey = (typeof ALLOWED_APP_STATE_KEYS)[number];

export const CANVAS_LIMITS = {
  // PoC 실측 반영 (DESIGN-v2 8.2): 5,000 요소 = 2.46MiB → 원문 3MiB 상한 + 전역 150MB 압축 예산
  maxSceneBytes: 3 * 1024 * 1024,
  maxElements: 5_000,
  maxFiles: 20,
  maxTotalImageBytes: 30 * 1024 * 1024, // 30 MiB (DESIGN-v2 12.3)
} as const;

export const ATT_REF_REGEX = /^att:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PtCanvasAppState {
  viewBackgroundColor: string;
  gridSize: number | null;
}

export interface PtCanvasSceneV1 {
  pt_schema: 1;
  type: 'excalidraw';
  version: 2;
  elements: ExcalidrawElement[];
  appState: PtCanvasAppState;
  pt_files: Record<string, AttRef>;
}

export interface CanvasCustomData {
  att?: AttRef;
  docId?: number;
  [key: string]: unknown;
}

export interface StoredAttachment {
  attRef: AttRef;
  docId: number;
  mimeType: BinaryFileData['mimeType'];
  dataURL: BinaryFileData['dataURL'];
  byteLength: number;
  created: number;
}

export interface AttachmentStore {
  upload(docId: number, dataURL: BinaryFileData['dataURL'], mimeType: BinaryFileData['mimeType']): Promise<StoredAttachment>;
  download(attRef: AttRef): Promise<StoredAttachment>;
  getDocId(attRef: AttRef): number | null;
}

export interface HydratedScene {
  elements: ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
  ptFiles: Record<string, AttRef>;
}

export interface StripResult {
  scene: PtCanvasSceneV1;
  json: string;
  byteLength: number;
  removedDeletedCount: number;
  removedUnusedFilesCount: number;
}
