// 읽기 전용 기획서 창. 이슈 옆과 나란히 보기 화면이 함께 쓴다.
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ExternalLink } from 'lucide-react';
import { useDocument, useRevision, useRevisionByVersion } from '../lib/queries';
import { DocBody } from '../components/DocBody';
import { ErrorBox, Loading } from '../components/ui';
import './docSide.css';

/** 창이 좁은지. 좁으면 나란히 두지 않고 접는다 */
export function useNarrow(px = 980) {
  const query = `(max-width: ${px}px)`;
  const read = () => globalThis.matchMedia?.(query).matches ?? false;
  const [narrow, setNarrow] = useState(read);
  useEffect(() => {
    const m = globalThis.matchMedia?.(query);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  return narrow;
}

/** ver: 'v3' 확정 버전, 'draft' 작성 중 초안 */
export function DocPane({ docId, ver, controls, label }: { docId: number; ver: string; controls: ReactNode; label: string }) {
  const doc = useDocument(docId);
  const version = ver === 'draft' ? undefined : Number(ver.slice(1));
  const byVer = useRevisionByVersion(docId, version);
  const head = useRevision(version ? null : doc.data?.head_rev_id);
  const rev = version ? byVer.data : head.data;
  const error = doc.error ?? (version ? byVer.error : head.error);
  return <section className="doc-pane" aria-label={label}>
    <div className="doc-pane-head">
      {controls}
      <Link className="doc-pane-open" to={version ? `/docs/${docId}/v/${version}` : `/docs/${docId}?tab=draft`} title="이 기획서 화면 열기" aria-label="이 기획서 화면 열기"><ExternalLink size={15} aria-hidden /></Link>
    </div>
    <div className="doc-pane-body" tabIndex={0} role="region" aria-label={`${label} 본문`}>
      {error ? <ErrorBox error={error} /> : !doc.data || !rev ? <Loading />
        : <DocBody key={rev.id} doc={doc.data} revision={rev} tab={rev.version_no === null ? 'draft' : 'published'} />}
    </div>
  </section>;
}
