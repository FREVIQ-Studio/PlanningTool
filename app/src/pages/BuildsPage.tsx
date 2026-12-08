import { Link, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useAllItems, useBuilds, useRefresh } from '../lib/queries';
import { rpc } from '../lib/api';
import { fmtDate } from '../lib/format';
import { BuildStatusBadge, ErrorBox, Loading, useAsk, useRun } from '../components/ui';

export function BuildsPage() {
  const builds = useBuilds();
  const items = useAllItems();
  const { canEdit } = useAuth();
  const ask = useAsk();
  const run = useRun();
  const refresh = useRefresh();
  const nav = useNavigate();

  const create = async () => {
    const latest = builds.data?.[0];
    const r = await ask({
      title: '새 빌드', fields: [
        { name: 'name', label: '빌드 이름', required: true, placeholder: '0.0.4', help: '숫자.숫자.숫자, 필요하면 -접미사 (예: 0.1.0-hotfix)' },
        { name: 'title', label: '제목' },
        { name: 'description', label: '설명', type: 'textarea' },
        { name: 'target', label: '목표일', type: 'date' },
        ...(latest ? [{ name: 'copy', label: `${latest.name}의 카테고리 복사`, type: 'checkbox' as const, initial: true }] : []),
      ],
    });
    if (!r) return;
    const id = await run(() => rpc<number>('create_build', {
      p_name: r.name, p_title: r.title || '', p_description: r.description || '', p_target_date: r.target || null,
      p_copy_categories_from: r.copy && latest ? latest.id : null,
    }), '빌드를 만들었습니다.');
    if (id) { refresh(); nav(`/builds/${id}`); }
  };

  if (builds.isLoading) return <Loading />;
  if (builds.error) return <ErrorBox error={builds.error} />;
  return (
    <div className="page">
      <div className="page-head"><h1>빌드 관리</h1>{canEdit && <button className="primary" onClick={create}>+ 새 빌드</button>}</div>
      <table className="table">
        <thead><tr><th>빌드</th><th>제목</th><th>상태</th><th>목표일</th><th>항목</th><th>처리</th><th>완료일</th></tr></thead>
        <tbody>
          {builds.data!.map((b) => {
            const its = (items.data ?? []).filter((i) => i.build_id === b.id);
            const done = its.filter((i) => i.status !== 'todo' && i.status !== 'in_progress').length;
            return (
              <tr key={b.id}>
                <td><Link to={`/builds/${b.id}`}><b>{b.name}</b></Link></td>
                <td>{b.title}</td>
                <td><BuildStatusBadge s={b.status} />{b.first_done_at && b.status === 'active' && <span className="badge warn">되돌림</span>}</td>
                <td>{fmtDate(b.target_date)}</td>
                <td>{its.length}</td>
                <td>{done} / {its.length}</td>
                <td>{fmtDate(b.closed_at)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
