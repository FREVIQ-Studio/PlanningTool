import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useDocument, useRevision, useRevisionList } from '../lib/queries';
import { fmtBytes, fmtDateTime } from '../lib/format';
import { ErrorBox, Loading, VersionBadge } from '../components/ui';
import { MarkdownDiff } from '../diff/MarkdownDiff';
import { CanvasDiff } from '../diff/CanvasDiff';
import { ReviewPanel } from '../v040/ReviewPanel';

export function RevisionsPage() {
  const { id } = useParams();
  const docId = Number(id);
  const doc = useDocument(docId);
  const revs = useRevisionList(docId);
  const nav = useNavigate();
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  if (revs.isLoading || doc.isLoading) return <Loading />;
  if (revs.error) return <ErrorBox error={revs.error} />;
  return (
    <div className="page">
      <div className="crumbs"><Link to="/docs">기획서</Link> › <Link to={`/docs/${docId}`}>{doc.data?.title}</Link> › 리비전</div>
      <div className="page-head"><h1>리비전</h1>
        <button className="primary" disabled={!a || !b || a === b} onClick={() => nav(`/docs/${docId}/diff?a=${Math.min(a!, b!)}&b=${Math.max(a!, b!)}`)}>선택한 두 리비전 비교</button></div>
      <p className="muted small">저장할 때마다 리비전이 쌓이고 지워지지 않습니다. 확정한 리비전에는 버전 번호(v)가 붙습니다. 비교할 두 리비전을 고르세요.</p>
      <table className="table">
        <thead><tr><th>A</th><th>B</th><th>리비전</th><th>버전</th><th>제목</th><th>저장</th><th>메모</th><th>확정</th><th>크기</th></tr></thead>
        <tbody>
          {revs.data!.map((r) => (
            <tr key={r.id} className={r.version_no ? 'published-row' : ''}>
              <td><input type="radio" name="a" checked={a === r.id} onChange={() => setA(r.id)} /></td>
              <td><input type="radio" name="b" checked={b === r.id} onChange={() => setB(r.id)} /></td>
              <td>r{r.rev_no}</td>
              <td>{r.version_no ? <Link to={`/docs/${docId}/v/${r.version_no}`}><VersionBadge v={r.version_no} /></Link> : <span className="muted">–</span>}</td>
              <td>{r.title}</td>
              <td className="small">{fmtDateTime(r.created_at)} {r.created_by_name}</td>
              <td className="small">{r.change_note}</td>
              <td className="small">{r.version_no && <>{fmtDateTime(r.published_at)} {r.published_by_name}<br />{r.publish_note}</>}</td>
              <td className="small muted">{fmtBytes(r.bytes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DiffPage() {
  const { id } = useParams();
  const docId = Number(id);
  const [sp] = useSearchParams();
  const doc = useDocument(docId);
  const a = useRevision(Number(sp.get('a')) || null);
  const b = useRevision(Number(sp.get('b')) || null);
  if (doc.isLoading || a.isLoading || b.isLoading) return <Loading />;
  if (!doc.data || !a.data || !b.data) return <ErrorBox error="비교할 리비전을 찾을 수 없습니다." />;
  if (a.data.document_id !== docId || b.data.document_id !== docId) return <ErrorBox error="다른 기획서의 리비전입니다." />;
  const label = (r: typeof a.data) => `r${r!.rev_no}${r!.version_no ? ` (v${r!.version_no})` : ''}`;
  return (
    <div className="page">
      <div className="crumbs"><Link to="/docs">기획서</Link> › <Link to={`/docs/${docId}`}>{doc.data?.title}</Link> › <Link to={`/docs/${docId}/revisions`}>리비전</Link> › 비교</div>
      <h1>{label(a.data)} ↔ {label(b.data)}</h1>
      {a.data.title !== b.data.title && <p>제목: <span className="del-inline">{a.data.title}</span> → <span className="add-inline">{b.data.title}</span></p>}
      {b.data.publish_note && <p className="small">확정 사유: {b.data.publish_note}</p>}
      {b.data.version_no === null && !doc.data.deleted_at && <ReviewPanel doc={doc.data} revision={b.data} compact />}
      {doc.data.kind === 'canvas' ? <CanvasDiff doc={doc.data} from={a.data} to={b.data} /> : <MarkdownDiff doc={doc.data} from={a.data} to={b.data} />}
    </div>
  );
}
