import { supabase } from '../lib/supabase';
import { CANVAS_FONT_VERSION } from './canvasFonts';
import { hydrateScene, parseCanvasSceneMeta } from './canvasCodec';
import { SupabaseAttachmentStore } from './supabaseAttachmentStore';

const RENDERER_VERSION = 'v1';
const MAX_THUMB_DIM = 1600;
const MAX_THUMB_BYTES = 1024 * 1024; // 1MB

// 캐시 키: 사용자/리비전/렌더러 버전/글꼴 버전 (DESIGN-v2 8.5)
const thumbCache = new Map<string, Blob>();

// 동시 렌더 1개로 제한하는 큐
let queue: Promise<void> = Promise.resolve();
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.then(() => undefined, () => undefined);
  return next;
}

export function clearCanvasThumbnailCache() {
  thumbCache.clear();
}

export async function renderCanvasThumbnailBlob(userId: string, revisionId: number, content: string): Promise<Blob> {
  const key = `${userId}/${revisionId}/${RENDERER_VERSION}/${CANVAS_FONT_VERSION}`;
  const cached = thumbCache.get(key);
  if (cached) return cached;

  return enqueue(async () => {
    const again = thumbCache.get(key);
    if (again) return again;

    const store = new SupabaseAttachmentStore(userId);
    const hydrated = await hydrateScene(content, store);
    // Excalidraw 모듈은 실제 렌더 시점에만 지연 로드
    const { exportSceneToPngBlob } = await import('./canvasExport');
    const blob = await exportSceneToPngBlob(hydrated.elements, hydrated.appState, hydrated.files, MAX_THUMB_DIM);
    if (blob.size <= MAX_THUMB_BYTES) {
      thumbCache.set(key, blob);
    }
    return blob;
  });
}

export function mountCanvasEmbed(anchor: HTMLAnchorElement, docId: number, version?: number): () => void {
  let cancelled = false;
  let blobUrl: string | null = null;
  let card: HTMLDivElement | null = null;

  void (async () => {
    const { data: doc } = await supabase
      .from('v_documents')
      .select('id, title, kind, latest_version_no, latest_published_rev_id')
      .eq('id', docId)
      .maybeSingle();

    if (cancelled || !doc || doc.kind !== 'canvas') return;

    const revQuery = version
      ? supabase.from('doc_revisions').select('id, version_no, content').eq('document_id', docId).eq('version_no', version).maybeSingle()
      : doc.latest_published_rev_id
        ? supabase.from('doc_revisions').select('id, version_no, content').eq('id', doc.latest_published_rev_id).maybeSingle()
        : Promise.resolve({ data: null });

    const { data: rev } = await revQuery;
    if (cancelled) return;

    const { data: authData } = await supabase.auth.getUser();
    const userId = authData.user?.id ?? '';

    const meta = rev ? parseCanvasSceneMeta(rev.content) : { elementCount: 0, fileCount: 0, schema: 1 };
    card = document.createElement('div');
    card.className = 'b-canvas-embed';

    const head = document.createElement('div');
    head.className = 'b-canvas-embed-head';
    const titleSpan = document.createElement('span');
    const verLabel = version ? `v${version}` : rev?.version_no ? `v${rev.version_no} (미고정)` : '확정본 없음';
    titleSpan.textContent = `캔버스 DOC-${doc.id} · ${doc.title} · ${verLabel} · 요소 ${meta.elementCount}개`;
    head.appendChild(titleSpan);

    if (rev) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'small-btn';
      btn.textContent = '미리보기';
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = '렌더 중…';
        try {
          const blob = await renderCanvasThumbnailBlob(userId, rev.id, rev.content);
          if (cancelled || !card) return;
          blobUrl = URL.createObjectURL(blob);
          const img = document.createElement('img');
          img.className = 'b-canvas-embed-img';
          img.src = blobUrl;
          img.alt = `${doc.title} 캔버스 미리보기`;
          btn.remove();
          card.appendChild(img);
        } catch {
          btn.textContent = '미리보기 실패';
          btn.disabled = false;
        }
      };
      head.appendChild(btn);
    }

    card.appendChild(head);
    anchor.after(card);
  })();

  return () => {
    cancelled = true;
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    if (card) card.remove();
  };
}
