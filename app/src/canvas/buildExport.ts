import { hydrateScene } from './canvasCodec';
import { exportSceneToPngBlob } from './canvasExport';
import { SupabaseAttachmentStore } from './supabaseAttachmentStore';

export async function renderPinnedCanvas(content: string, userId: string): Promise<Blob | null> {
  const scene = await hydrateScene(content, new SupabaseAttachmentStore(userId));
  if (!scene.elements.some((element) => !element.isDeleted)) return null;
  return exportSceneToPngBlob(scene.elements, scene.appState, scene.files, 2048);
}
