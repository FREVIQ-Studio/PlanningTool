// 첨부 업로드 공용 (docs/DESIGN-ai-cli.md 4.7·8.16): 객체 경로 UUID를 요청 ID에서 파생해 재시도에도 같은 경로
import { readFileSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import type { Ctx } from '../core/context';
import { PtError, usage } from '../core/errors';
import { uuidV5 } from '../core/ids';

export const ATTACH_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf',
  html: 'text/html', htm: 'text/html',
};
export const ISSUE_TYPES = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'html', 'htm']);
export const MAX_ATTACH_BYTES = 10 * 1024 * 1024;

let seq = 0;

export async function uploadAttachment(ctx: Ctx, scope: 'docs' | 'issues', ownerId: number, file: string, name?: string): Promise<{ id: string; path: string; name: string; markdown: string; bytes: number }> {
  const ext = extname(file).slice(1).toLowerCase();
  const mime = ATTACH_TYPES[ext];
  if (!mime || (scope === 'issues' && !ISSUE_TYPES.has(ext))) {
    throw usage(`${scope === 'issues' ? '이슈' : '기획서'} 첨부로 올릴 수 없는 형식입니다: .${ext} (가능: ${Object.keys(ATTACH_TYPES).filter((x) => scope === 'docs' || ISSUE_TYPES.has(x)).join(', ')})`);
  }
  let size: number;
  try { size = statSync(file).size; } catch { throw usage(`파일을 읽을 수 없습니다: ${file}`); }
  if (size > MAX_ATTACH_BYTES) throw new PtError('INVALID', `첨부는 ${MAX_ATTACH_BYTES / 1048576}MB 이하만 올립니다.`);
  const bytes = new Uint8Array(readFileSync(file));
  const objectId = uuidV5(ctx.ids.base, `upload#${seq++}`);
  const path = `${scope}/${ownerId}/${objectId}.${ext === 'jpeg' ? 'jpeg' : ext}`;
  const original = (name ?? basename(file)).slice(0, 200);
  const state = await ctx.upload(path, bytes, mime);
  if (state === 'exists') ctx.warn('같은 요청으로 이미 올린 파일이 있어 등록만 다시 합니다.');
  const id = await ctx.write<string>(scope === 'docs' ? 'register_attachment' : 'register_issue_attachment',
    scope === 'docs' ? { p_document_id: ownerId, p_storage_path: path, p_original_name: original } : { p_issue_id: ownerId, p_storage_path: path, p_original_name: original });
  const isImage = mime.startsWith('image/');
  return { id, path, name: original, bytes: size, markdown: isImage ? `![${original.replace(/[[\]]/g, '')}](att:${id})` : `[${original.replace(/[[\]]/g, '')}](att:${id})` };
}
