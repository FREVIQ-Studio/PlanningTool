import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { arc, pie } from 'd3-shape';
import { AlertTriangle, CheckSquare, Plus } from 'lucide-react';
import type { DashboardCardSpec, IssueStatus } from '../lib/types';
import { ISSUE_STATUS_LABEL, ISSUE_STATUS_ORDER, useIssueStats } from '../lib/queries/laneB';
import { useAuth } from '../auth/AuthProvider';
import { Badge, Button, Card, EmptyState, StatNumber } from '../components/ui/index';

const STATUS_COLORS: Record<IssueStatus, string> = {
  todo: 'var(--chart-5)',
  in_progress: 'var(--chart-3)',
  review: 'var(--chart-4)',
  done: 'var(--chart-1)',
  canceled: 'var(--chart-2)',
};

function MyTasksCard({ buildId }: { buildId: number | null }) {
  const stats = useIssueStats(buildId);
  const { isAdmin } = useAuth();
  const s = stats.data;
  return (
    <Card>
      <div className="page-head">
        <h2 className="row gap"><CheckSquare size={16} /> 내 할 일</h2>
        <Link className="small" to="/issues?assignee=me">보드 보기</Link>
      </div>
      {stats.isLoading ? <p className="muted small">불러오는 중…</p> : !s ? <EmptyState>이슈 정보를 불러올 수 없습니다.</EmptyState> : (
        <>
          <div className="b-stat-row">
            <span>내 미완료 이슈</span>
            <Link to="/issues?assignee=me"><StatNumber>{s.my_open}</StatNumber>건</Link>
          </div>
          <div className="b-stat-row">
            <span>마감 지남</span>
            <span className={s.my_overdue > 0 ? 'b-overdue' : 'muted'}>{s.my_overdue}건</span>
          </div>
          <div className="b-stat-row">
            <span>미배정 이슈</span>
            <Link to="/issues?assignee=unassigned" className="muted">{s.unassigned_open}건</Link>
          </div>
          {isAdmin && s.disabled_assignee_open > 0 && (
            <div className="banner warn" style={{ marginTop: 8 }}>
              <AlertTriangle size={14} /> 비활성 담당자 이슈 {s.disabled_assignee_open}건 — <Link to="/issues?reassign=1">일괄 교체</Link>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function IssueStatusDonutCard({ buildId }: { buildId: number | null }) {
  const stats = useIssueStats(buildId);
  const [asTable, setAsTable] = useState(false);
  const s = stats.data;
  const counts = s?.by_status ?? { todo: 0, in_progress: 0, review: 0, done: 0, canceled: 0 };
  const total = s?.total ?? 0;
  const slices = pie<IssueStatus>().value((k) => counts[k]).sort(null)(ISSUE_STATUS_ORDER);
  const arcGen = arc<typeof slices[number]>().innerRadius(46).outerRadius(68).padAngle(0.02);
  const summaryLabel = ISSUE_STATUS_ORDER.map((k) => `${ISSUE_STATUS_LABEL[k]} ${counts[k]}건`).join(', ');

  return (
    <Card>
      <div className="page-head">
        <h2>이슈 상태{buildId ? ' (현재 빌드)' : ''}</h2>
        <Button onClick={() => setAsTable((v) => !v)}>{asTable ? '차트로 보기' : '표로 보기'}</Button>
      </div>
      {stats.isLoading ? <p className="muted small">불러오는 중…</p> : total === 0 ? (
        <EmptyState>등록된 이슈가 없습니다.</EmptyState>
      ) : asTable ? (
        <table className="table">
          <thead><tr><th>상태</th><th>건수</th><th>비율</th></tr></thead>
          <tbody>
            {ISSUE_STATUS_ORDER.map((k) => (
              <tr key={k}>
                <td>{ISSUE_STATUS_LABEL[k]}</td>
                <td>{counts[k]}</td>
                <td>{total ? Math.round((counts[k] / total) * 100) : 0}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="b-donut-wrap">
          <svg className="b-donut-svg" viewBox="-74 -74 148 148" role="img" aria-label={`이슈 상태 분포: ${summaryLabel}, 완료율 ${s?.completion_pct ?? 0}%`}>
            {slices.map((sl) => (
              <path key={sl.data} d={arcGen(sl) ?? ''} fill={STATUS_COLORS[sl.data]} />
            ))}
            <text textAnchor="middle" dy="4" className="b-donut-center">{s?.completion_pct ?? 0}%</text>
            <text textAnchor="middle" dy="20" className="b-donut-sub">완료</text>
          </svg>
          <div className="b-donut-legend">
            {ISSUE_STATUS_ORDER.map((k) => (
              <div key={k} className="b-donut-legend-row">
                <span><span className="b-donut-dot" style={{ background: STATUS_COLORS[k] }} />{ISSUE_STATUS_LABEL[k]}</span>
                <strong>{counts[k]}</strong>
              </div>
            ))}
            {(s?.overdue ?? 0) > 0 && (
              <div className="b-donut-legend-row">
                <Badge tone="danger">마감 지남 {s!.overdue}건</Badge>
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

export const laneBCards: DashboardCardSpec[] = [
  { id: 'b-my-tasks', area: 'side-top', order: 10, Component: MyTasksCard },
  { id: 'b-issue-donut', area: 'chart-narrow', order: 20, Component: IssueStatusDonutCard },
];

export function DashboardActionB({ buildId, canParticipate }: { buildId: number | null; canParticipate: boolean }) {
  const nav = useNavigate();
  if (!canParticipate) return null;
  return (
    <Button variant="primary" onClick={() => nav(buildId ? `/builds/${buildId}/board?create=1` : '/issues?create=1')}>
      <Plus size={16} />새 이슈
    </Button>
  );
}
