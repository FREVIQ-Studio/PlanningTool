// 이슈 스크린샷 (v0.4.0): 붙여넣기·끌어 놓기한 이미지를 WebP로 줄여 issues/<id>/<uuid>.<ext>에 올리고 att:<id>로 넣는다.
// v0.5.0: 끌어 놓은 HTML 파일도 그대로 올리고 링크([이름](att:<id>))로 넣는다. 앱은 샌드박스 미리보기로 연다.
import { useState, type ClipboardEvent, type DragEvent } from 'react';
import { rpc, select } from './api';
import { attachMime, prepareUpload } from './image';
import { supabase } from './supabase';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const ISSUE_TYPES = [...IMAGE_TYPES, 'text/html'];
// v0.5.5: 댓글 입력창 + 버튼의 파일 고르기 창에 쓰는 형식
export const ISSUE_ACCEPT = [...ISSUE_TYPES, '.html', '.htm'].join(',');
const ATT_RE = /att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
// 댓글 글자에서는 이미지·HTML 첨부 마크다운을 빼고 썸네일·파일 칩으로 보여 준다
const IMAGE_MD_RE = /!?\[([^\]]*)\]\(att:[0-9a-f-]{36}\)/gi;

export function imageFiles(list: FileList | DataTransferItemList | null | undefined): File[] {
  if (!list) return [];
  const out: File[] = [];
  for (const entry of Array.from(list as ArrayLike<File | DataTransferItem>)) {
    const file = entry instanceof File ? entry : entry.kind === 'file' ? entry.getAsFile() : null;
    if (file && IMAGE_TYPES.includes(file.type)) out.push(file);
  }
  return out.slice(0, 5);
}

// 끌어 놓기: 이미지와 HTML (붙여넣기는 이미지만)
export function issueFiles(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []).filter((f) => ISSUE_TYPES.includes(attachMime(f))).slice(0, 5);
}

export function linkMarkdown(name: string, id: string) {
  return `[${name.replace(/[[\]]/g, '') || '첨부'}](att:${id})`;
}

export function attachmentIds(body: string): string[] {
  return [...new Set([...body.matchAll(ATT_RE)].map((m) => m[1].toLowerCase()))];
}

// 댓글은 일반 글자로 보이므로 이미지 마크다운을 빼고 썸네일로 보여 준다.
export function stripImageRefs(body: string): string {
  return body.replace(IMAGE_MD_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

export function imageMarkdown(name: string, id: string) {
  return `![${name.replace(/[[\]]/g, '') || '스크린샷'}](att:${id})`;
}

export async function uploadIssueImage(issueId: number, file: File): Promise<string> {
  if (!ISSUE_TYPES.includes(attachMime(file))) throw new Error('이슈에는 이미지(PNG·JPEG·WebP·GIF)와 HTML만 붙일 수 있습니다.');
  const { blob, ext, mime } = await prepareUpload(file);
  const path = `issues/${issueId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('attachments').upload(path, blob, { contentType: mime, upsert: false });
  if (error) throw new Error(`업로드 실패: ${error.message}`);
  const name = file.name && file.name !== 'image.png' ? file.name : `스크린샷.${ext}`;
  const id = await rpc<string>('register_issue_attachment', { p_issue_id: issueId, p_storage_path: path, p_original_name: name });
  return mime === 'text/html' ? linkMarkdown(name, id) : imageMarkdown(name, id);
}

// 새 이슈: 먼저 만들고 나서 이미지를 올린 뒤 설명 끝에 붙인다.
export async function appendImagesToNewIssue(issueId: number, files: File[], description: string) {
  if (!files.length) return 0;
  const refs: string[] = [];
  for (const f of files) refs.push(await uploadIssueImage(issueId, f));
  return appendRefsToIssue(issueId, refs, description);
}

// 이미 올린 첨부의 마크다운을 이슈 설명 끝에 붙이고 붙인 개수를 돌려준다.
export async function appendRefsToIssue(issueId: number, refs: string[], description: string) {
  if (!refs.length) return 0;
  const row = await select<{ version: number; description: string } | null>((s) => s.from('issues').select('version,description').eq('id', issueId).maybeSingle());
  const base = row?.description ?? description;
  await rpc('update_issue', { p_id: issueId, p_expected_version: row?.version ?? 1, p_patch: { description: `${base}${base ? '\n\n' : ''}${refs.join('\n')}` }, p_reason: null });
  return refs.length;
}

// 붙여넣기·끌어 놓기 처리. issueId가 없으면(새 이슈) onFiles로 넘긴다.
export function useIssueImageDrop({ issueId, onInsert, onFiles, onError }: {
  issueId: number | null; onInsert?: (markdown: string) => void; onFiles?: (files: File[]) => void; onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const handle = async (files: File[]) => {
    if (!files.length) return false;
    if (!issueId) { onFiles?.(files); return true; }
    setBusy(true);
    try {
      for (const f of files) onInsert?.(await uploadIssueImage(issueId, f));
    } catch (e) { onError((e as Error).message); }
    finally { setBusy(false); }
    return true;
  };
  return {
    busy, over,
    // v0.5.5: 파일 고르기 창(+ 버튼)으로 고른 파일
    pick: async (list: File[]) => {
      const files = list.filter((f) => ISSUE_TYPES.includes(attachMime(f))).slice(0, 5);
      if (!files.length) { onError('이슈에는 이미지(PNG·JPEG·WebP·GIF)와 HTML만 붙일 수 있습니다.'); return false; }
      return handle(files);
    },
    bind: {
      onPaste: (e: ClipboardEvent) => {
        const files = imageFiles(e.clipboardData?.items ?? e.clipboardData?.files);
        if (files.length) { e.preventDefault(); void handle(files); }
      },
      onDragOver: (e: DragEvent) => { if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) { e.preventDefault(); setOver(true); } },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        const files = issueFiles(e.dataTransfer?.files);
        if (files.length) { e.preventDefault(); void handle(files); }
      },
    },
  };
}
