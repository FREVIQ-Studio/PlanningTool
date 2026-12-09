// 댓글 첨부 썸네일 (v0.4.0). 첨부는 사용자 세션으로 직접 내려받는다.
import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { loadAttachment } from '../components/MarkdownView';
import { attachmentIds } from '../lib/issueAttachments';

export function AttachmentThumbs({ body }: { body: string }) {
  const ids = attachmentIds(body);
  const { profile } = useAuth();
  const uid = profile?.id ?? '';
  const [urls, setUrls] = useState<Record<string, string | null>>({});
  const [zoom, setZoom] = useState<string | null>(null);
  const key = ids.join(',');
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const made: string[] = [];
    for (const id of key.split(',')) {
      void loadAttachment(uid, id).then((blob) => {
        if (cancelled) return;
        const u = blob ? URL.createObjectURL(blob) : null;
        if (u) made.push(u);
        setUrls((m) => ({ ...m, [id]: u }));
      });
    }
    return () => { cancelled = true; made.forEach((u) => URL.revokeObjectURL(u)); };
  }, [key, uid]);
  if (!ids.length) return null;
  return <div className="v040-thumbs">
    {ids.map((id) => urls[id] === undefined ? <span key={id} className="v040-thumb att-loading" aria-label="첨부 불러오는 중" />
      : urls[id] === null ? <span key={id} className="v040-thumb att-missing">첨부를 불러올 수 없음</span>
      : <button key={id} type="button" className={`v040-thumb${zoom === id ? ' zoom' : ''}`} onClick={() => setZoom(zoom === id ? null : id)} title={zoom === id ? '줄이기' : '크게 보기'}>
          <img src={urls[id]!} alt="첨부 이미지" />
        </button>)}
  </div>;
}
