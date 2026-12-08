import { useState } from 'react';
import { Link } from 'react-router';
import { useDashboardSeries, useLaneACounts } from '../lib/queries/laneA';
import type { DashboardCardSpec } from '../lib/types';
import { ErrorBox } from '../components/ui';
import { Badge, Button, Card, DataTable, EmptyState, StatNumber } from '../components/ui/index';

function ReviewCard({ buildId }: { buildId: number | null }) {
  const counts = useLaneACounts(buildId);
  return <Card>
    <h2>확인 대기</h2>
    {counts.error && <ErrorBox error={counts.error} />}
    {counts.data ? <Link to="/notifications"><StatNumber>{counts.data.ack_pending}</StatNumber>건 열람 확인</Link> :
      <p className="muted">연결 후 확인할 수 있습니다.</p>}
  </Card>;
}

function WritingCard({ buildId }: { buildId: number | null }) {
  const counts = useLaneACounts(buildId);
  if (!counts.data) return null;
  return <Card>
    <h2>기획 검토</h2>
    <div className="row gap wrap">
      <Link to="/docs"><Badge tone="warn">미해결 질문 {counts.data.questions}건</Badge></Link>
      <Link to="/docs"><Badge tone="info">AI 초안 {counts.data.ai_drafts}건</Badge></Link>
    </div>
  </Card>;
}

function FlowCard({ buildId }: { buildId: number | null }) {
  const [table, setTable] = useState(false);
  const series = useDashboardSeries(buildId);
  const points = series.data?.points ?? [];
  const last = points.at(-1);
  const max = Math.max(1, ...points.flatMap((point) => [point.items, point.issues]));
  const coordinates = (key: 'items' | 'issues') => points.map((point, index) =>
    `${16 + index / Math.max(1, points.length - 1) * 448},${96 - point[key] / max * 76}`).join(' ');
  return <Card className="a-flow">
    <header className="row gap wrap"><h2>빌드 흐름</h2>
      {last && <Button onClick={() => setTable(!table)}>{table ? '차트로 보기' : '표로 보기'}</Button>}</header>
    {series.error && <ErrorBox error={series.error} />}
    {!last ? <EmptyState>표시할 빌드 흐름이 없습니다.</EmptyState> : table ? <DataTable columns={['날짜', '완료 항목', '완료 이슈']}>
      {points.map((point) => <tr key={point.day}><td>{point.day}</td><td>{point.items}</td><td>{point.issues}</td></tr>)}
    </DataTable> : <>
      <svg viewBox="0 0 480 108" role="img" aria-label={`일별 누적 완료. 항목 ${last.items}개, 이슈 ${last.issues}개`}>
        {[20, 58, 96].map((y) => <line key={y} x1="16" x2="464" y1={y} y2={y} className="a-flow-grid" />)}
        <polygon className="a-flow-area" points={`16,96 ${coordinates('items')} ${points.length > 1 ? '464' : '16'},96`} />
        <polyline className="a-flow-items" points={coordinates('items')} />
        <polyline className="a-flow-issues" points={coordinates('issues')} />
      </svg>
      <div className="a-flow-dates"><span>{points[0].day}</span><span>{last.day}</span></div>
      <p className="row gap wrap"><Badge tone="ok">완료 항목 {last.items}</Badge><Badge tone="info">완료 이슈 {last.issues}</Badge></p>
    </>}
  </Card>;
}

export const laneACards: DashboardCardSpec[] = [
  { id: 'ack-pending', area: 'side-top', order: 10, Component: ReviewCard },
  { id: 'build-flow', area: 'chart-wide', order: 10, Component: FlowCard },
  { id: 'writing-review', area: 'extra', order: 10, Component: WritingCard },
];
