import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useAllItems, useDocuments, useRefresh } from '../lib/queries';
import { rpc } from '../lib/api';
import { DISCIPLINE, fmtDateTime, recentMark } from '../lib/format';
import type { Discipline, DocumentRow } from '../lib/types';
import { DisciplineDot, ErrorBox, Loading, PublishBadge, VersionBadge, useAsk, useRun } from '../components/ui';

export function DocsPage() {
  const docs = useDocuments();
  const items = useAllItems();
  const { canEdit, isAdmin } = useAuth();
  const [disc, setDisc] = useState<Discipline | 'all'>('all');
  const [state, setState] = useState<'all' | 'draft' | 'changes' | 'unlinked' | 'deleted'>('all');
  const [q, setQ] = useState('');
  const ask = useAsk();
  const run = useRun();
  const refresh = useRefresh();
  const nav = useNavigate();

  const linked = useMemo(() => new Set((items.data ?? []).map((i) => i.document_id).filter(Boolean)), [items.data]);
  const all = docs.data ?? [];
  const match = (d: DocumentRow) =>
    (disc === 'all' || d.discipline === disc) && (!q || d.title.includes(q))
    && (state === 'deleted' ? !!d.deleted_at : !d.deleted_at)
    && (state !== 'draft' || d.publish_state === 'draft')
    && (state !== 'changes' || d.publish_state === 'published_with_changes')
    && (state !== 'unlinked' || !linked.has(d.id));
  const filtering = disc !== 'all' || q || state !== 'all';

  const create = async (parent: DocumentRow | null) => {
    const r = await ask({ title: parent ? `"${parent.title}" 아래 새 기획서` : '새 기획서', fields: [
      { name: 'title', label: '제목', required: true },
      { name: 'discipline', label: '직군', type: 'select', initial: parent?.discipline ?? 'common', options: Object.entries(DISCIPLINE).map(([value, label]) => ({ value, label })) },
    ] });
    if (!r) return;
    const id = await run(() => rpc<number>('create_document', { p_parent_id: parent?.id ?? null, p_discipline: r.discipline, p_title: r.title, p_content: `# ${r.title}\n\n` }), '기획서를 만들었습니다.');
    if (id) { refresh(); nav(`/docs/${id}/edit`); }
  };

  if (docs.isLoading) return <Loading />;
  if (docs.error) return <ErrorBox error={docs.error} />;

  const children = (pid: number | null) => all.filter((d) => d.parent_id === pid && !d.deleted_at).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const Row = ({ d, depth }: { d: DocumentRow; depth: number }) => {
    const mark = recentMark(d.created_at, d.updated_at);
    return (
      <>
        <tr>
          <td style={{ paddingLeft: 8 + depth * 20 }}><DisciplineDot d={d.discipline} /> <Link to={`/docs/${d.id}`}>{d.title}</Link>{mark && <span className={`mark m-${mark}`}>{mark}</span>}</td>
          <td className="muted small">DOC-{d.id}</td>
          <td><PublishBadge s={d.publish_state} /></td>
          <td><VersionBadge v={d.latest_version_no} draft /></td>
          <td className="small">{linked.has(d.id) ? '빌드 연결' : <span className="muted">연결 없음</span>}</td>
          <td className="small muted">{fmtDateTime(d.updated_at)} {d.updated_by_name ?? d.created_by_name}</td>
          <td>{canEdit && !filtering && <button className="link" onClick={() => create(d)}>+ 하위</button>}</td>
        </tr>
        {!filtering && children(d.id).map((c) => <Row key={c.id} d={c} depth={depth + 1} />)}
      </>
    );
  };
  const rows = filtering ? all.filter(match) : children(null);

  return (
    <div className="page">
      <div className="page-head"><h1>기획서 라이브러리</h1>{canEdit && <button className="primary" onClick={() => create(null)}>+ 새 기획서</button>}</div>
      <p className="muted small">기획서 원본은 하나입니다. 빌드에는 확정한 버전이 고정되고, 원본을 고쳐도 지난 빌드의 고정 버전은 바뀌지 않습니다.</p>
      <div className="toolbar">
        <input placeholder="제목으로 찾기" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={disc} onChange={(e) => setDisc(e.target.value as Discipline | 'all')}>
          <option value="all">모든 직군</option>{Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={state} onChange={(e) => setState(e.target.value as typeof state)}>
          <option value="all">전체</option><option value="draft">확정 전 초안</option><option value="changes">작성 중 변경 있음</option>
          <option value="unlinked">빌드 연결 없음</option>{isAdmin && <option value="deleted">삭제된 기획서</option>}
        </select>
      </div>
      <table className="table">
        <thead><tr><th>제목</th><th>코드</th><th>상태</th><th>최신 확정</th><th>빌드</th><th>마지막 수정</th><th /></tr></thead>
        <tbody>{rows.map((d) => <Row key={d.id} d={d} depth={0} />)}</tbody>
      </table>
    </div>
  );
}
