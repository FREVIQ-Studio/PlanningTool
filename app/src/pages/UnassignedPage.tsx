import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { useUnassigned } from '../lib/queries';
import { select } from '../lib/api';
import { KIND, fmtDateTime } from '../lib/format';
import type { BuildItem, DocumentRow } from '../lib/types';
import { DisciplineBadge, Empty, ErrorBox, ItemStatusBadge, Loading, PublishBadge, VersionBadge } from '../components/ui';
import { AddItemDialog } from './BuildDetailPage';

const SECTIONS: { key: BuildItem['unassigned_reason']; title: string; help: string }[] = [
  { key: 'no_build', title: '빌드에 배정되지 않은 항목', help: '기획은 있지만 아직 어느 빌드에서 할지 정하지 않은 항목' },
  { key: 'no_document', title: '기획서가 연결되지 않은 항목', help: '빌드에는 있지만 근거 기획서가 없는 항목' },
  { key: 'no_pin', title: '확정 버전이 고정되지 않은 항목', help: '기획서가 아직 확정 전이라 버전이 고정되지 않은 항목. 기획서를 확정한 뒤 항목 화면에서 고정하세요.' },
];

export function UnassignedPage() {
  const list = useUnassigned();
  const { canEdit } = useAuth();
  const [adding, setAdding] = useState(false);
  const docs = useQuery({
    queryKey: ['unlinked-docs'],
    queryFn: () => select<DocumentRow[]>((s) => s.from('v_unlinked_documents').select('*').order('updated_at', { ascending: false })),
  });
  if (list.isLoading) return <Loading />;
  if (list.error) return <ErrorBox error={list.error} />;
  return (
    <div className="page">
      <div className="page-head"><h1>미배정</h1>{canEdit && <button className="primary" onClick={() => setAdding(true)}>+ 미배정 항목</button>}</div>
      {SECTIONS.map((s) => {
        const rows = list.data!.filter((i) => i.unassigned_reason === s.key);
        return (
          <section key={s.key} className="card">
            <h3>{s.title} <span className="count">{rows.length}</span></h3>
            <p className="muted small">{s.help}</p>
            {rows.length === 0 ? <Empty>없음</Empty> : (
              <table className="table"><thead><tr><th>직군</th><th>항목</th><th>종류</th><th>빌드</th><th>기획서</th><th>상태</th><th>수정</th></tr></thead><tbody>
                {rows.map((i) => (
                  <tr key={i.id}>
                    <td><DisciplineBadge d={i.discipline} /></td>
                    <td><Link to={`/items/${i.id}`}>{i.title}</Link></td>
                    <td>{KIND[i.kind]}</td>
                    <td>{i.build_id ? <Link to={`/builds/${i.build_id}`}>{i.build_name}</Link> : <span className="muted">–</span>}</td>
                    <td>{i.document_id ? <Link to={`/docs/${i.document_id}`}>{i.document_title}</Link> : <span className="muted">–</span>}</td>
                    <td><ItemStatusBadge s={i.status} /></td>
                    <td className="small muted">{fmtDateTime(i.updated_at)}</td>
                  </tr>))}
              </tbody></table>
            )}
          </section>
        );
      })}
      <section className="card">
        <h3>어느 빌드에도 연결되지 않은 기획서 <span className="count">{docs.data?.length ?? 0}</span></h3>
        {(docs.data ?? []).length === 0 ? <Empty>없음</Empty> : (
          <table className="table"><thead><tr><th>기획서</th><th>직군</th><th>상태</th><th>최신 확정</th><th>수정</th></tr></thead><tbody>
            {docs.data!.map((d) => (
              <tr key={d.id}><td><Link to={`/docs/${d.id}`}>{d.title}</Link></td><td><DisciplineBadge d={d.discipline} /></td>
                <td><PublishBadge s={d.publish_state} /></td><td><VersionBadge v={d.latest_version_no} draft /></td><td className="small muted">{fmtDateTime(d.updated_at)}</td></tr>))}
          </tbody></table>
        )}
      </section>
      {adding && <AddItemDialog build={null} cats={[]} onClose={() => setAdding(false)} />}
    </div>
  );
}
