// "내 할 일·검토함" (v0.4.0): 담당 기획서, 내 이슈, 검토 요청, 열람 확인 요청, 답할 질문을 마감순으로 한 화면에 모은다.
// 항목을 누르면 원본 화면(기획서·이슈·항목·댓글)으로 이동한다.
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { CalendarClock, CheckSquare, X } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useMyWork, type MyWorkKind, type MyWorkRow } from '../lib/queries/v3';
import { fmtDate } from '../lib/format';
import type { DashboardCardSpec } from '../lib/types';
import { dismissDueAlarm, filterActiveDueAlarms, useDismissedDueAlarms } from '../notify/dueAlarm';
import { ErrorBox, Loading } from '../components/ui';
import { Badge, Card, EmptyState, IconButton, Segmented, StatNumber } from '../components/ui/index';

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

export const KIND_LABEL: Record<MyWorkKind, string> = {
  doc: '담당 기획서', issue: '내 이슈', review: '검토 요청', ack: '열람 확인', question: '답할 질문',
};
const KIND_TONE: Record<MyWorkKind, 'info' | 'warn' | 'ok' | 'neutral' | 'danger'> = {
  doc: 'neutral', issue: 'info', review: 'warn', ack: 'ok', question: 'danger',
};

export type DueGroup = 'overdue' | 'today' | 'next' | 'none';
export const GROUP_LABEL: Record<DueGroup, string> = { overdue: '마감 지남', today: '오늘', next: '다음', none: '마감 없음' };

// 마감일로 묶는다. 같은 묶음 안에서는 마감이 빠른 순, 그다음 검토·질문 같은 응답 요청을 먼저.
export function groupByDue(rows: MyWorkRow[], today: string): Record<DueGroup, MyWorkRow[]> {
  const out: Record<DueGroup, MyWorkRow[]> = { overdue: [], today: [], next: [], none: [] };
  const weight: Record<MyWorkKind, number> = { review: 0, question: 1, ack: 2, issue: 3, doc: 4 };
  for (const r of rows) {
    const g: DueGroup = !r.due ? 'none' : r.due < today ? 'overdue' : r.due === today ? 'today' : 'next';
    out[g].push(r);
  }
  for (const g of Object.keys(out) as DueGroup[]) {
    out[g].sort((a, b) => (a.due ?? '').localeCompare(b.due ?? '') || weight[a.kind] - weight[b.kind] || b.at.localeCompare(a.at));
  }
  return out;
}

export function MyTasksPage() {
  const { profile } = useAuth();
  const uid = profile?.id;
  const work = useMyWork(uid);
  const dismissed = useDismissedDueAlarms(uid);
  const [kind, setKind] = useState<MyWorkKind | 'all'>('all');
  const today = todayIso();
  const active = useMemo(() => filterActiveDueAlarms(work.data ?? [], today, dismissed), [work.data, today, dismissed]);
  const rows = useMemo(() => active.filter((r) => kind === 'all' || r.kind === kind), [active, kind]);
  const groups = useMemo(() => groupByDue(rows, today), [rows, today]);
  const counts = useMemo(() => {
    const c: Partial<Record<MyWorkKind, number>> = {};
    for (const r of active) c[r.kind] = (c[r.kind] ?? 0) + 1;
    return c;
  }, [active]);
  return <div className="page">
    <div className="page-head">
      <div><h1>내 할 일·검토함</h1><p className="muted small">담당 기획서, 내 이슈, 검토 요청, 열람 확인 요청, 답할 질문을 마감순으로 모았습니다. 마감일로부터 3일이 지나거나 지운 알람은 자동으로 숨겨집니다.</p></div>
      <div className="actions"><Link to="/issues?assignee=me" className="small">이슈 보드에서 보기</Link></div>
    </div>
    <Segmented label="종류" value={kind} onChange={setKind} options={[
      { value: 'all', label: `전체 ${active.length}` },
      ...(Object.keys(KIND_LABEL) as MyWorkKind[]).map((k) => ({ value: k, label: `${KIND_LABEL[k]} ${counts[k] ?? 0}` })),
    ]} />
    {work.isLoading && <Loading />}
    {work.error && <ErrorBox error={work.error} />}
    {work.data && (rows.length === 0 ? <EmptyState>지금 챙길 일이 없습니다.</EmptyState> :
      (Object.keys(groups) as DueGroup[]).filter((g) => groups[g].length).map((g) => <section key={g} className="v040-work-group">
        <h2 className={`v040-work-head v040-due-${g}`}>{GROUP_LABEL[g]} <span className="muted small">{groups[g].length}</span></h2>
        <ul className="v040-work-list">
          {groups[g].map((r) => <li key={`${r.kind}:${r.id}`}>
            <Badge tone={KIND_TONE[r.kind]}>{KIND_LABEL[r.kind]}</Badge>
            <Link to={r.path} className="v040-work-title">{r.title}</Link>
            <span className="muted small v040-work-sub">{r.sub}</span>
            <span className="v040-work-end">
              <DueBadge due={r.due} />
              <IconButton label={`${r.title} 알람 지우기`} onClick={() => dismissDueAlarm(uid, r)}><X size={14} /></IconButton>
            </span>
          </li>)}
        </ul>
      </section>))}
  </div>;
}

function MyTasksCard() {
  const { profile } = useAuth();
  const uid = profile?.id;
  const work = useMyWork(uid);
  const dismissed = useDismissedDueAlarms(uid);
  const today = todayIso();
  const rows = filterActiveDueAlarms(work.data ?? [], today, dismissed);
  const groups = groupByDue(rows, today);
  const reviews = rows.filter((r) => r.kind === 'review' || r.kind === 'question').length;
  return <Card>
    <div className="page-head">
      <h2 className="row gap"><CheckSquare size={16} /> 내 할 일·검토함</h2>
      <Link className="small" to="/my-tasks">모두 보기</Link>
    </div>
    {work.isLoading ? <p className="muted small">불러오는 중…</p> : rows.length === 0 ? <EmptyState>지금 챙길 일이 없습니다.</EmptyState> : <>
      <div className="b-stat-row"><span>전체</span><Link to="/my-tasks"><StatNumber>{rows.length}</StatNumber>건</Link></div>
      {groups.overdue.length > 0 && <div className="b-stat-row"><span className="row gap"><CalendarClock size={14} /> 마감 지남</span><span className="b-overdue">{groups.overdue.length}건</span></div>}
      {groups.today.length > 0 && <div className="b-stat-row"><span>오늘 마감</span><span>{groups.today.length}건</span></div>}
      {reviews > 0 && <div className="b-stat-row"><span>검토·질문 응답</span><span>{reviews}건</span></div>}
      <ul className="v3-task-list">
        {[...groups.overdue, ...groups.today, ...groups.next, ...groups.none].slice(0, 5).map((r) =>
          <li key={`${r.kind}:${r.id}`}>
            <Link to={r.path}>{r.title}</Link>
            <span className="v3-task-end">
              <DueBadge due={r.due} />
              <IconButton label={`${r.title} 알람 지우기`} onClick={() => dismissDueAlarm(uid, r)}><X size={13} /></IconButton>
            </span>
          </li>)}
      </ul>
    </>}
  </Card>;
}

export const v3Cards: DashboardCardSpec[] = [
  { id: 'v3-my-tasks', area: 'side-top', order: 5, Component: MyTasksCard },
];
