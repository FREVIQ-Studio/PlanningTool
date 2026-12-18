// 기획서 라이브러리 외부 파일 드래그 앤 드롭 추가 (0.10.2)
// - 마크다운(.md/.markdown)·텍스트(.txt)는 본문으로 바로 기획서를 만든다.
// - 이미지(PNG·JPEG·WebP·GIF)·PDF·HTML은 새 기획서를 만들고 첨부로 올린 뒤 본문에 연결한다.
import { attachMime, prepareUpload } from './image';
import { rpc } from './api';
import { supabase } from './supabase';
import type { Discipline } from './types';

export type DroppedFileKind = 'text' | 'attachment' | 'unsupported';

const TEXT_MAX_BYTES = 2 * 1024 * 1024;
const TEXT_EXT_RE = /\.(md|markdown|txt)$/i;
const ATT_REF_RE = /att:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function classifyDroppedFile(file: Pick<File, 'name' | 'type'>): DroppedFileKind {
  if (TEXT_EXT_RE.test(file.name) || file.type === 'text/markdown' || file.type === 'text/plain') return 'text';
  const mime = attachMime(file as File);
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp' || mime === 'image/gif'
    || mime === 'application/pdf' || mime === 'text/html') {
    return 'attachment';
  }
  return 'unsupported';
}

export function titleFromFileName(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').trim();
  const stripped = base.replace(/\.[^.\s]+$/, '');
  const candidate = (stripped || base).replace(/\s+/g, ' ').trim();
  return (candidate || '새 문서').slice(0, 200);
}

export interface DropImportDeps {
  rpcCall?: typeof rpc;
  prepare?: typeof prepareUpload;
  uploadBlob?: (path: string, blob: Blob, contentType: string) => Promise<void>;
  uuid?: () => string;
  storageBlocked?: boolean;
}

export interface DropImportResult {
  addedIds: number[];
  failed: { name: string; error: string }[];
}

export const UNSUPPORTED_FILE_MSG = '마크다운(.md), 텍스트(.txt), 이미지(PNG·JPEG·WebP·GIF), PDF, HTML 파일만 추가할 수 있습니다.';

async function defaultUploadBlob(path: string, blob: Blob, contentType: string): Promise<void> {
  const { error } = await supabase.storage.from('attachments').upload(path, blob, { contentType, upsert: false });
  if (error) throw new Error(`업로드 실패: ${error.message}`);
}

export async function importDroppedFiles(
  files: readonly File[],
  targetParentId: number | null,
  discipline: Discipline,
  deps: DropImportDeps = {},
): Promise<DropImportResult> {
  const call = deps.rpcCall ?? rpc;
  const prepare = deps.prepare ?? prepareUpload;
  const uploadBlob = deps.uploadBlob ?? defaultUploadBlob;
  const uuid = deps.uuid ?? (() => crypto.randomUUID());

  const addedIds: number[] = [];
  const failed: { name: string; error: string }[] = [];

  for (const file of files) {
    const kind = classifyDroppedFile(file);
    const title = titleFromFileName(file.name);
    try {
      if (kind === 'unsupported') {
        throw new Error(UNSUPPORTED_FILE_MSG);
      }
      if (kind === 'text') {
        if (file.size > TEXT_MAX_BYTES) throw new Error('텍스트 파일은 2MB 이하만 추가할 수 있습니다.');
        const raw = await file.text();
        if (ATT_REF_RE.test(raw)) throw new Error('본문에 첨부 참조(att:)가 포함된 파일은 바로 추가할 수 없습니다.');
        const docId = await call<number>('create_document', {
          p_parent_id: targetParentId,
          p_discipline: discipline,
          p_title: title,
          p_content: raw || `# ${title}\n\n`,
        });
        addedIds.push(docId);
      } else {
        if (deps.storageBlocked) throw new Error('저장 공간 제한으로 파일을 올릴 수 없습니다.');
        // 문서를 만들기 전에 파일 형식·크기·변환을 먼저 검증한다(실패 시 빈 문서가 남지 않게).
        const { blob, ext, mime } = await prepare(file);
        const docId = await call<number>('create_document', {
          p_parent_id: targetParentId,
          p_discipline: discipline,
          p_title: title,
          p_content: '',
        });
        const attId = uuid();
        const path = `docs/${docId}/${attId}.${ext}`;
        await uploadBlob(path, blob, mime);
        const registeredId = await call<string>('register_attachment', {
          p_document_id: docId,
          p_storage_path: path,
          p_original_name: file.name || `${title}.${ext}`,
        });
        const link = mime === 'application/pdf' || mime === 'text/html'
          ? `[${file.name || title}](att:${registeredId})`
          : `![${file.name || title}](att:${registeredId})`;
        await call('save_document', {
          p_id: docId,
          p_base_rev_no: 1,
          p_title: title,
          p_content: `# ${title}\n\n${link}\n`,
          p_change_note: '파일 드래그 앤 드롭 추가',
        });
        addedIds.push(docId);
      }
    } catch (e) {
      failed.push({ name: file.name || title, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return { addedIds, failed };
}
