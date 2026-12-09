// 댓글 첨부 썸네일 (v0.4.0). 첨부는 사용자 세션으로 직접 내려받는다.
// v0.5.0: HTML 첨부는 썸네일 대신 파일 칩으로 보이고, 누르면 샌드박스 미리보기를 연다.
import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { loadAttachment } from '../components/MarkdownView';
import { HtmlPreview } from '../components/HtmlPreview';
import { attachmentIds } from '../lib/issueAttachments';

type Loaded = { url: string; html: null } | { url: null; html: string } | null;

function linkName(body: string, id: string): string {
  const m = new RegExp(`\\[([^\\]]*)\\]\\(att:${id}\\)`, 'i').exec(body);
  return m?.[1] || 'attachment.html';
}

export function AttachmentThumbs({ body }: { body: string }) {
  const ids = attachmentIds(body);
  const { profile } = useAuth();
  const uid = profile?.id ?? '';
  const [items, setItems] = useState<Record<string, Loaded>>({});
  const [zoom, setZoom] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const key = ids.join(',');
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const made: string[] = [];
    for (const id of key.split(',')) {
      void loadAttachment(uid, id).then(async (blob) => {
        if (cancelled) return;
        let v: Loaded = null;
        if (blob?.type === 'text/html') v = { url: null, html: await blob.text() };
        else if (blob) { const u = URL.createObjectURL(blob); made.push(u); v = { url: u, html: null }; }
        if (!cancelled) setItems((m) => ({ ...m, [id]: v }));
      });
    }
    return () => { cancelled = true; made.forEach((u) => URL.revokeObjectURL(u)); };
  }, [key, uid]);
  if (!ids.length) return null;
  const open = preview ? items[preview] : null;
  return <div className="v040-thumbs">
    {ids.map((id) => {
      const it = items[id];
      if (it === undefined) return <span key={id} className="v040-thumb att-loading" aria-label="첨부 불러오는 중" />;
      if (it === null) return <span key={id} className="v040-thumb att-missing">첨부를 불러올 수 없음</span>;
      if (it.html !== null) {
        return <button key={id} type="button" className="badge att-file-chip" onClick={() => setPreview(id)} title="HTML 미리보기">
          HTML · {linkName(body, id)}
        </button>;
      }
      return <button key={id} type="button" className={`v040-thumb${zoom === id ? ' zoom' : ''}`} onClick={() => setZoom(zoom === id ? null : id)} title={zoom === id ? '줄이기' : '크게 보기'}>
        <img src={it.url} alt="첨부 이미지" />
      </button>;
    })}
    {preview && open && open.html !== null && <HtmlPreview attId={preview} name={linkName(body, preview)} html={open.html} onClose={() => setPreview(null)} />}
  </div>;
}
