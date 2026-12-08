import { useEffect, useMemo, useRef } from 'react';
import { renderMarkdown } from '../lib/markdown';
import { supabase } from '../lib/supabase';
import { attachmentCache, openExternal } from '../lib/native';
import { useAuth } from '../auth/AuthProvider';

// 첨부는 사용자 세션으로 직접 내려받는다 (서명 URL 없음). 받은 파일은 첨부 id로 캐시 (DESIGN 7.3)
async function loadAttachment(userId: string, attId: string): Promise<Blob | null> {
  const cached = await attachmentCache.get(userId, attId);
  if (cached) return cached;
  const { data: row } = await supabase.from('attachments').select('storage_path, mime').eq('id', attId).maybeSingle();
  if (!row) return null;
  const { data, error } = await supabase.storage.from('attachments').download(row.storage_path);
  if (error || !data) return null;
  const blob = new Blob([data], { type: row.mime });
  await attachmentCache.put(userId, attId, blob).catch(() => {});
  return blob;
}

export function MarkdownView({ source }: { source: string }) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  const ref = useRef<HTMLDivElement>(null);
  const { session } = useAuth();
  const uid = session?.user.id ?? '';

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = html; // DOMPurify를 거친 HTML만 대입
    const urls: string[] = [];
    el.querySelectorAll<HTMLImageElement>('img[data-att-id]').forEach(async (img) => {
      img.classList.add('att-loading');
      const blob = await loadAttachment(uid, img.dataset.attId!);
      img.classList.remove('att-loading');
      if (!blob) { img.alt = `[첨부를 불러올 수 없음] ${img.alt}`; img.classList.add('att-missing'); return; }
      const u = URL.createObjectURL(blob);
      urls.push(u);
      img.src = u;
    });
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, [html, uid]);

  const onClick = async (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    if (a.dataset.attId) {
      const blob = await loadAttachment(uid, a.dataset.attId);
      if (blob) {
        const u = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = u; link.download = a.textContent || 'attachment'; link.click();
        setTimeout(() => URL.revokeObjectURL(u), 10_000);
      }
      return;
    }
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) return;
    await openExternal(href);
  };

  return <div className="markdown" ref={ref} onClick={onClick} />;
}
