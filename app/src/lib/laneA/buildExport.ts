import { renderMarkdown } from '../markdown';
import { ITEM_STATUS } from '../format';
import type { Build, BuildItem, Revision } from '../types';
import { readable } from '../../scenario/model';

export const EXPORT_LIMIT = 50 * 1024 * 1024;
const ATTACHMENT = /att:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})/gi;
type ExportItem = Pick<BuildItem, 'id' | 'title' | 'category_name' | 'scope_note' | 'status'
  | 'document_id' | 'document_kind' | 'pinned_revision_id' | 'pinned_version_no'>;
export interface ExportSnapshot { build: Build; items: ExportItem[] }
export interface ExportReaders {
  revision: (id: number) => Promise<Revision | null>;
  attachment: (rev: number, id: string) => Promise<Blob | null>;
  canvasPng?: (revision: Revision) => Promise<Blob | null>;
}
export class ExportTooLarge extends Error {
  constructor() { super('내보내기 파일은 50MiB까지 저장할 수 있습니다.'); }
}
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const markdownText = (text: string) => text.replace(/[\\`*_{}\[\]<>#+!|]/g, '\\$&').replace(/\s+/g, ' ').trim();
const canvasLink = (item: ExportItem) => `planningtool://open/DOC-${item.document_id}@v${item.pinned_version_no}`;

function fileData(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function composeBuildExport(snapshot: ExportSnapshot, format: 'md' | 'html', readers: ExportReaders, includeAttachments = true) {
  const doc = document.implementation.createHTMLDocument(`Build ${snapshot.build.name} · ${snapshot.build.title}`);
  const parts: string[] = [];
  const misses = new Set<string>();
  const cache = new Map<string, string | null>();
  let embeddedBytes = 0;
  let contentBytes = 0;
  let missingRevisions = 0;

  const element = (parent: HTMLElement, tag: string, text: string) => {
    const node = doc.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  };
  const title = `Build ${snapshot.build.name} · ${snapshot.build.title}`;
  element(doc.body, 'h1', title);
  parts.push(`# ${markdownText(title)}`);
  if (snapshot.build.description) {
    element(doc.body, 'p', snapshot.build.description);
    parts.push(markdownText(snapshot.build.description));
  }
  for (const item of snapshot.items) {
    const section = doc.createElement('section');
    doc.body.append(section);
    const itemTitle = `ITEM-${item.id} · ${item.title}`;
    element(section, 'h2', itemTitle);
    const meta = [item.category_name ?? '카테고리 없음', ITEM_STATUS[item.status],
      item.pinned_version_no ? `DOC-${item.document_id} v${item.pinned_version_no}` : '고정 기획서 없음'].join(' · ');
    element(section, 'p', meta);
    parts.push(`## ${markdownText(itemTitle)}\n\n${markdownText(meta)}`);
    if (item.scope_note) {
      element(section, 'p', item.scope_note);
      parts.push(markdownText(item.scope_note));
    }
    if (!item.pinned_revision_id) continue;
    const canvas = item.document_kind === 'canvas';
    if (canvas && (!includeAttachments || !readers.canvasPng)) {
      const label = `캔버스 DOC-${item.document_id} v${item.pinned_version_no} (앱에서 열기)`;
      element(section, 'a', label).setAttribute('href', canvasLink(item));
      parts.push(`[${label}](${canvasLink(item)})`);
      continue;
    }
    const pinned = await readers.revision(item.pinned_revision_id);
    // 시나리오 원고는 구조 정보(주석)를 빼고 글만 내보낸다
    const revision = pinned && { ...pinned, content: readable(pinned.content) };
    if (!revision || revision.version_no !== item.pinned_version_no || revision.document_id !== item.document_id) {
      missingRevisions++;
      element(section, 'p', '고정 기획서를 불러올 수 없습니다.');
      parts.push('고정 기획서를 불러올 수 없습니다.');
      continue;
    }
    contentBytes += bytes(revision.content);
    if (contentBytes > EXPORT_LIMIT) throw new ExportTooLarge();
    if (canvas) {
      const label = `캔버스 DOC-${item.document_id} v${item.pinned_version_no}`;
      const blob = await readers.canvasPng?.(revision).catch(() => null);
      if (blob?.type === 'image/png' && blob.size > 0) {
        if (contentBytes + embeddedBytes + Math.ceil(blob.size / 3) * 4 > EXPORT_LIMIT) throw new ExportTooLarge();
        const url = await fileData(blob);
        embeddedBytes += url.length;
        const img = doc.createElement('img');
        img.alt = label;
        img.src = url;
        section.append(img);
        parts.push(`![${label}](${url})`);
      } else {
        const linkLabel = `${label} (앱에서 열기)`;
        element(section, 'a', linkLabel).setAttribute('href', canvasLink(item));
        parts.push(`[${linkLabel}](${canvasLink(item)})`);
      }
      continue;
    }
    const attachmentUses = [...revision.content.matchAll(ATTACHMENT)];
    const attachmentUrls = new Map<string, string | null>();
    for (const match of attachmentUses) {
      const id = match[1].toLowerCase();
      const key = `${revision.id}:${id}`;
      if (!cache.has(key)) {
        const blob = includeAttachments ? await readers.attachment(revision.id, id).catch(() => null) : null;
        if (blob && !/^(image\/(png|jpeg|webp|gif)|application\/pdf)$/i.test(blob.type)) {
          cache.set(key, null);
        } else if (blob) {
          if (contentBytes + embeddedBytes + Math.ceil(blob.size / 3) * 4 > EXPORT_LIMIT) throw new ExportTooLarge();
          cache.set(key, await fileData(blob));
        } else cache.set(key, null);
      }
      const url = cache.get(key) ?? null;
      attachmentUrls.set(id, url);
      if (url) {
        embeddedBytes += url.length;
        if (contentBytes + embeddedBytes > EXPORT_LIMIT) throw new ExportTooLarge();
      } else misses.add(id);
    }
    if (format === 'md') {
      const links = revision.content.replace(/!?\[([^\]\r\n]*)\]\(att:([0-9a-f-]{36})\)/gi,
        (raw, label: string, id: string) => attachmentUrls.get(id.toLowerCase()) ? raw : `[첨부 누락] ${label}`);
      parts.push(links.replace(ATTACHMENT, (_raw, id: string) => attachmentUrls.get(id.toLowerCase()) ?? '[첨부 누락]'));
    } else {
      const content = doc.createElement('div');
      content.innerHTML = renderMarkdown(revision.content);
      for (const node of content.querySelectorAll<HTMLElement>('[data-att-id]')) {
        const url = attachmentUrls.get(node.dataset.attId ?? '');
        if (url && node instanceof HTMLImageElement && url.startsWith('data:image/')) node.src = url;
        else if (url && node instanceof HTMLAnchorElement) { node.href = url; node.download = node.textContent || 'attachment'; }
        else node.replaceWith(doc.createTextNode(`[첨부 누락] ${node.getAttribute('alt') ?? node.textContent ?? ''}`));
      }
      section.append(content);
    }
  }
  if (misses.size || missingRevisions) {
    const summary = [misses.size ? `첨부 ${misses.size}개 누락` : '', missingRevisions ? `고정 기획서 ${missingRevisions}개 누락` : ''].filter(Boolean).join(' · ');
    element(doc.body, 'p', summary);
    parts.push(summary);
  }
  element(doc.head, 'style', 'body{max-width:860px;margin:2rem auto;padding:0 1rem;font:16px/1.65 system-ui,sans-serif;color:#161a24} section{border-top:1px solid #ccd2dc;margin-top:2rem} img{max-width:100%;height:auto} pre{white-space:pre-wrap} table{border-collapse:collapse} td,th{border:1px solid #ccd2dc;padding:.3rem .6rem}');
  const content = format === 'html' ? '<!doctype html>\n' + doc.documentElement.outerHTML : parts.join('\n\n') + '\n';
  if (bytes(content) > EXPORT_LIMIT) throw new ExportTooLarge();
  return { content, missingAttachments: misses.size, missingRevisions };
}
