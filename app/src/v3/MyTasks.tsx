// v0.3 "내 할 일": 내가 담당자로 지정된 기획서만 보여 준다(이슈는 보드의 "내 이슈"에서 본다).
import { Link } from 'react-router';
import { CalendarClock, CheckSquare } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useMyAssignedDocs } from '../lib/queries/v3';
import { DISCIPLINE, fmtDate } from '../lib/format';
import type { DashboardCardSpec, DocumentRow } from '../lib/types';
import { ErrorBox, Loading, PublishBadge } from '../components/ui';
import { Badge, Card, DataTable, EmptyState, StatNumber } from '../components/ui/index';

export function todayIso(now = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function DueBadge({ due }: { due: string | null | undefined }) {
  if (!due) return <span className="muted small">마감 없음</span>;
  const today = todayIso();
  const tone = due < today ? 'danger' : due === today ? 'warn' : 'neutral';
  return <Badge tone={tone}>{due < today ? '지남 · ' : due === today ? '오늘 · ' : ''}{fmtDate(due)}</Badge>;
}

export function MyTasksPage() {
  const { profile } = useAuth();
  const docs = useMyAssignedDocs(profile?.id);
  return <div className="page">
    <div className="page-head">
      <div><h1>내 할 일</h1><p className="muted small">내가 담당자로 지정된 기획서입니다. 담당자는 기획서 화면 오른쪽 위 "담당·마감"에서 정합니다.</p></div>
      <div className="actions"><Link to="/issues?assignee=me" className="small">내 이슈 보기</Link></div>
    </div>
    {docs.isLoading && <Loading />}
    {docs.error && <ErrorBox error={docs.error} />}
    {docs.data && (docs.data.length === 0 ? <EmptyState>담당으로 지정된 기획서가 없습니다.</EmptyState> :
      <DataTable columns={['기획서', '직군', '상태', '마감']}>
        {docs.data.map((d: DocumentRow) => <tr key={d.id}>
          <td><Link to={`/docs/${d.id}`}><strong>{d.title}</strong></Link> <span className="muted small">DOC-{d.id}</span></td>
          <td className="small">{DISCIPLINE[d.discipline]}</td>
          <td><PublishBadge s={d.publish_state} /></td>
          <td><DueBadge due={d.due_date} /></td>
        </tr>)}
      </DataTable>)}
  </div>;
}

function MyTasksCard() {
  const { profile } = useAuth();
  const docs = useMyAssignedDocs(profile?.id);
  const rows = docs.data ?? [];
  const today = todayIso();
  const overdue = rows.filter((d) => d.due_date && d.due_date < today).length;
  return <Card>
    <div className="page-head">
      <h2 className="row gap"><CheckSquare size={16} /> 내 할 일</h2>
      <Link className="small" to="/my-tasks">모두 보기</Link>
    </div>
    {docs.isLoading ? <p className="muted small">불러오는 중…</p> : rows.length === 0 ? <EmptyState>담당 기획서가 없습니다.</EmptyState> : <>
      <div className="b-stat-row"><span>담당 기획서</span><Link to="/my-tasks"><StatNumber>{rows.length}</StatNumber>건</Link></div>
      {overdue > 0 && <div className="b-stat-row"><span className="row gap"><CalendarClock size={14} /> 마감 지남</span><span className="b-overdue">{overdue}건</span></div>}
      <ul className="v3-task-list">
        {rows.slice(0, 5).map((d) => <li key={d.id}><Link to={`/docs/${d.id}`}>{d.title}</Link><DueBadge due={d.due_date} /></li>)}
      </ul>
    </>}
  </Card>;
}

export const v3Cards: DashboardCardSpec[] = [
  { id: 'v3-my-tasks', area: 'side-top', order: 5, Component: MyTasksCard },
];
