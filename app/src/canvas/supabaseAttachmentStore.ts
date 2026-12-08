import type { BinaryFileData } from '@excalidraw/excalidraw/types';
import { supabase } from '../lib/supabase';
import { rpc } from '../lib/api';
import { attachmentCache } from '../lib/native';
import { prepareUpload } from '../lib/image';
import type { AttachmentStore, AttRef, StoredAttachment } from './types';

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('파일을 읽을 수 없습니다.'));
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToFile(dataUrl: string, mimeType: string): Promise<File> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const ext = mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
  return new File([blob], `canvas-image.${ext}`, { type: mimeType });
}

export class SupabaseAttachmentStore implements AttachmentStore {
  private readonly docMap = new Map<AttRef, number>();
  constructor(private readonly userId: string) {}

  getDocId(attRef: AttRef): number | null {
    return this.docMap.get(attRef) ?? null;
  }

  async upload(
    docId: number,
    dataURL: BinaryFileData['dataURL'],
    mimeType: BinaryFileData['mimeType'],
  ): Promise<StoredAttachment> {
    const file = await dataUrlToFile(dataURL, mimeType);
    const { blob, ext, mime } = await prepareUpload(file);
    const attId = crypto.randomUUID();
    const path = `docs/${docId}/${attId}.${ext}`;
    const { error } = await supabase.storage.from('attachments').upload(path, blob, { contentType: mime, upsert: false });
    if (error) throw new Error(`캔버스 이미지 업로드 실패: ${error.message}`);
    const registeredId = await rpc<string>('register_attachment', {
      p_document_id: docId,
      p_storage_path: path,
      p_original_name: `canvas-${attId.slice(0, 8)}.${ext}`,
    });
    const attRef: AttRef = `att:${registeredId}`;
    this.docMap.set(attRef, docId);
    if (this.userId) await attachmentCache.put(this.userId, registeredId, blob).catch(() => {});
    const normalizedUrl = (await blobToDataUrl(blob)) as BinaryFileData['dataURL'];
    return {
      attRef,
      docId,
      mimeType: mime as BinaryFileData['mimeType'],
      dataURL: normalizedUrl,
      byteLength: blob.size,
      created: Date.now(),
    };
  }

  async download(attRef: AttRef): Promise<StoredAttachment> {
    const attId = attRef.slice(4);
    const { data: row } = await supabase
      .from('attachments')
      .select('document_id, storage_path, mime, size_bytes, created_at')
      .eq('id', attId)
      .maybeSingle();
    if (!row) throw new Error(`첨부를 찾을 수 없습니다 (${attRef})`);
    this.docMap.set(attRef, row.document_id);

    let blob: Blob | null = null;
    if (this.userId) {
      blob = await attachmentCache.get(this.userId, attId);
    }
    if (!blob) {
      const { data, error } = await supabase.storage.from('attachments').download(row.storage_path);
      if (error || !data) throw new Error(`첨부 다운로드 실패 (${attRef})`);
      blob = new Blob([data], { type: row.mime });
      if (this.userId) await attachmentCache.put(this.userId, attId, blob).catch(() => {});
    }

    const dataURL = (await blobToDataUrl(blob)) as BinaryFileData['dataURL'];
    return {
      attRef,
      docId: row.document_id,
      mimeType: row.mime as BinaryFileData['mimeType'],
      dataURL,
      byteLength: blob.size,
      created: Date.parse(row.created_at) || Date.now(),
    };
  }
}
