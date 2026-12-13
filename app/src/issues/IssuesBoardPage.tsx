import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  DndContext,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AlertTriangle, Ban, GripVertical, Link2, Plus, Users } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useBuilds } from '../lib/queries';
import {
  ISSUE_PRIORITY_LABEL,
  ISSUE_STATUS_LABEL,
  ISSUE_STATUS_ORDER,
  ISSUE_TYPE_LABEL,
  useInvalidateLaneB,
  useIssues,
  useIssueStats,
  useMembers,
  type IssueFilter,
} from '../lib/queries/laneB';
import { rpc } from '../lib/api';
import { DISCIPLINE, fmtDate } from '../lib/format';
import type { IssueDetailRow, IssueStatus } from '../lib/types';
import { ErrorBox, Loading, useRun } from '../components/ui';
import { Avatar, Badge, Button, DataTable, EmptyState, Segmented } from '../components/ui/index';
import { IssueCreateDialog } from './IssueCreateDialog';
import { IssueDrawer } from './IssueDrawer';
import { ReassignIssuesDialog } from './ReassignIssuesDialog';

function initialView(v: string | null): 'board' | 'backlog' | 'list' {
  return v === 'backlog' || v === 'list' ? v : 'board';
}

export function IssuesBoardPage({ routeBuildMode = false }: { routeBuildMode?: boolean }) {
  const { id } = useParams();
  const [search, setSearch] = useSearchParams();
  const nav = useNavigate();
  const { canParticipate, isAdmin } = useAuth();
  const builds = useBuilds();
  const members = useMembers();
  const run = useRun();
  const invalidate = useInvalidateLaneB();

  const routeBuildId = routeBuildMode && id ? Number(id) : null;
  const routeIssueId = !routeBuildMode && id ? Number(id) : null;
  const activeBuild = (builds.data ?? []).find((b) => b.status === 'active') ?? builds.data?.[0] ?? null;

  const [view, setView] = useState<'board' | 'backlog' | 'list'>(initialView(search.get('view')));
  // '' = 진행 중 빌드(기본), 'all' = 모든 빌드와 백로그, 숫자 = 그 빌드.
  // 내 이슈·담당자 필터로 들어오면 빌드와 상관없이 모두 보여 준다(홈 "내 미완료 이슈" 수와 목록이 같아야 한다).
  const [selectedBuild, setSelectedBuild] = useState<string>(routeBuildId ? String(routeBuildId)
    : (search.get('build') ?? (search.get('assignee') ? 'all' : '')));
  const [q, setQ] = useState(search.get('q') ?? '');
  const [assignee, setAssignee] = useState(search.get('assignee') ?? '');
  // 0.7.1: 위쪽 "전체 이슈·내 이슈" 보기 줄이 주소(?assignee=)를 바꾸면 필터를 따라간다
  const urlAssignee = search.get('assignee') ?? '';
  const seenUrlAssignee = useRef(urlAssignee);
  useEffect(() => {
    if (urlAssignee === seenUrlAssignee.current) return;
    seenUrlAssignee.current = urlAssignee;
    setAssignee(urlAssignee);
    if (urlAssignee && !routeBuildId) setSelectedBuild('all');
  }, [urlAssignee, routeBuildId]);
  const changeAssignee = (value: string) => {
    setAssignee(value);
    seenUrlAssignee.current = value;
    setSearch((p) => { const n = new URLSearchParams(p); if (value) n.set('assignee', value); else n.delete('assignee'); return n; }, { replace: true });
  };
  const [priority, setPriority] = useState(search.get('priority') ?? '');
  const [type, setType] = useState(search.get('type') ?? '');
  const [discipline, setDiscipline] = useState(search.get('discipline') ?? '');
  const [includeOldClosed, setIncludeOldClosed] = useState(false);
  const [creating, setCreating] = useState(search.get('create') === '1');
  const [reassignOpen, setReassignOpen] = useState(search.get('reassign') === '1');
  const [drawerIssueId, setDrawerIssueId] = useState<number | null>(routeIssueId);
  // 열려 있는 동안 주소가 다른 이슈로 바뀌면(빠른 버그 신고로 새 이슈를 만들었을 때 등) 그 이슈를 연다
  useEffect(() => { if (routeIssueId) setDrawerIssueId(routeIssueId); }, [routeIssueId]);

  const allBuilds = !routeBuildId && view !== 'backlog' && selectedBuild === 'all';
  const effectiveBuildId = routeBuildId ?? (view === 'backlog' || allBuilds ? null
    : selectedBuild ? Number(selectedBuild) : (activeBuild?.id ?? null));

  const filter = useMemo<IssueFilter>(() => {
    const f: IssueFilter = {};
    if (view === 'backlog') f.build_id = 'backlog';
    else if (effectiveBuildId) f.build_id = effectiveBuildId;
    if (q.trim()) f.q = q.trim();
    if (assignee) f.assignee_id = assignee;
    if (priority) f.priority = priority;
    if (type) f.type = type;
    if (discipline) f.discipline = discipline;
    if (view === 'board' && !includeOldClosed) f.recent_closed_only = true;
    return f;
  }, [view, effectiveBuildId, q, assignee, priority, type, discipline, includeOldClosed]);

  // 만든 이슈가 지금 보는 범위(빌드·백로그) 밖이면 보이도록 범위를 넓힌다
  const showCreated = (issueBuildId: number | null) => {
    if (routeBuildId || view === 'backlog') return;
    if (issueBuildId !== effectiveBuildId && !allBuilds) setSelectedBuild('all');
  };

  const issuesQ = useIssues(filter);
  const statsQ = useIssueStats(effectiveBuildId);
  const issues = issuesQ.data ?? [];

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const byStatus = useMemo(() => {
    const map: Record<IssueStatus, IssueDetailRow[]> = { todo: [], in_progress: [], review: [], done: [], canceled: [] };
    for (const iss of issues) map[iss.status].push(iss);
    return map;
  }, [issues]);

  const onDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;
    const draggedId = Number(active.id);
    const dragged = issues.find((x) => x.id === draggedId);
    if (!dragged) return;

    const overStr = String(over.id);
    let targetStatus: IssueStatus = dragged.status;
    let afterId: number | null = null;
    let beforeId: number | null = null;

    if (overStr.startsWith('col:')) {
      targetStatus = overStr.slice(4) as IssueStatus;
      const colItems = byStatus[targetStatus].filter((x) => x.id !== dragged.id);
      afterId = colItems.length > 0 ? colItems[colItems.length - 1].id : null;
    } else {
      const overIssue = issues.find((x) => x.id === Number(overStr));
      if (!overIssue || overIssue.id === dragged.id) return;
      targetStatus = overIssue.status;
      const colItems = byStatus[targetStatus].filter((x) => x.id !== dragged.id);
      const idx = colItems.findIndex((x) => x.id === overIssue.id);
      afterId = idx > 0 ? colItems[idx - 1].id : null;
      beforeId = overIssue.id;
    }

    // 여러 빌드를 함께 볼 때는 다른 빌드 카드가 이웃일 수 있으므로 열 끝으로 옮긴다
    const sameBuild = (id: number | null) => id === null || issues.find((x) => x.id === id)?.build_id === dragged.build_id;
    if (!sameBuild(afterId) || !sameBuild(beforeId)) { afterId = null; beforeId = null; }
    const res = await run(() => rpc('move_issue', {
      p_id: dragged.id,
      p_expected_version: dragged.version,
      p_status: targetStatus,
      p_after_id: afterId,
      p_before_id: beforeId,
    }));
    if (res !== undefined) invalidate(dragged.id);
  };

  const openIssue = (issueId: number) => {
    setDrawerIssueId(issueId);
  };

  const closeDrawer = () => {
    setDrawerIssueId(null);
    if (routeIssueId) nav('/issues', { replace: true });
  };

  const curBuildObj = (builds.data ?? []).find((b) => b.id === effectiveBuildId);
  const activeHumans = (members.data ?? []).filter((m) => m.status === 'active' && !m.is_ai);

  return (
    <div className="page page-full">
      <div className="b-board-head">
        <div>
          <h1>{view === 'backlog' ? '백로그' : curBuildObj ? `Build ${curBuildObj.name} ${view === 'list' ? '이슈 목록' : '보드'}` : view === 'list' ? '이슈 목록' : '이슈 보드'}</h1>
          <p className="muted small">
            {view === 'backlog' ? '빌드에 배정되지 않은 작업 목록입니다.' : '카드를 끌어 상태와 우선순위를 정리하세요. 완료 열은 기본으로 최근 14일만 표시합니다.'}
          </p>
        </div>
        <div className="actions">
          <Segmented
            label="보기 방식"
            options={[{ value: 'board', label: '보드' }, { value: 'backlog', label: '백로그' }, { value: 'list', label: '목록' }]}
            value={view}
            onChange={(next) => { setView(next); setSearch((prev) => { const n = new URLSearchParams(prev); n.set('view', next); return n; }, { replace: true }); }}
          />
          {isAdmin && (statsQ.data?.disabled_assignee_open ?? 0) > 0 && (
            <Button onClick={() => setReassignOpen(true)}>
              <Users size={15} /> 담당자 교체 ({statsQ.data!.disabled_assignee_open})
            </Button>
          )}
          {canParticipate && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus size={16} /> 새 이슈
            </Button>
          )}
        </div>
      </div>

      {/* 필터 막대 */}
      <div className="b-filter-bar">
        {!routeBuildId && view !== 'backlog' && (
          <select aria-label="빌드 선택" value={allBuilds ? 'all' : selectedBuild || (effectiveBuildId ? String(effectiveBuildId) : 'all')}
            onChange={(e) => setSelectedBuild(e.target.value)}>
            <option value="all">모든 빌드·백로그</option>
            {(builds.data ?? []).filter((b) => b.status !== 'archived').map((b) => (
              <option key={b.id} value={b.id}>Build {b.name} ({b.status})</option>
            ))}
          </select>
        )}
        <input placeholder="제목 또는 ISSUE-번호 검색" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="담당자 필터" value={assignee} onChange={(e) => changeAssignee(e.target.value)}>
          <option value="">모든 담당자</option>
          <option value="me">내 이슈</option>
          <option value="unassigned">미배정</option>
          {activeHumans.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>
        <select aria-label="우선순위 필터" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">모든 우선순위</option>
          {Object.entries(ISSUE_PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="종류 필터" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">모든 종류</option>
          {Object.entries(ISSUE_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="직군 필터" value={discipline} onChange={(e) => setDiscipline(e.target.value)}>
          <option value="">모든 직군</option>
          {Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {view === 'board' && (
          <label className="check small">
            <input type="checkbox" checked={includeOldClosed} onChange={(e) => setIncludeOldClosed(e.target.checked)} /> 14일 이전 완료 포함
          </label>
        )}
      </div>

      {issuesQ.isLoading && <Loading />}
      {issuesQ.error && <ErrorBox error={issuesQ.error} />}

      {!issuesQ.isLoading && !issuesQ.error && view === 'board' && (
        <DndContext sensors={sensors} collisionDetection={closestCorners} onDragEnd={(e) => void onDragEnd(e)}>
          <div className="b-board-grid">
            {ISSUE_STATUS_ORDER.map((st) => (
              <BoardColumn key={st} status={st} items={byStatus[st]} onOpen={openIssue} />
            ))}
          </div>
        </DndContext>
      )}

      {!issuesQ.isLoading && !issuesQ.error && (view === 'backlog' || view === 'list') && (
        issues.length === 0 ? <EmptyState>조건에 맞는 이슈가 없습니다.</EmptyState> : (
          <DataTable columns={['코드', '제목', '상태', '우선순위', '담당자', '빌드/항목', '마감일']}>
            {issues.map((iss) => {
              const overdue = iss.due_date && iss.status !== 'done' && iss.status !== 'canceled' && iss.due_date < new Date().toISOString().slice(0, 10);
              return (
                <tr key={iss.id} style={{ cursor: 'pointer' }} onClick={() => openIssue(iss.id)}>
                  <td className="muted small">ISSUE-{iss.id}</td>
                  <td>
                    <strong>{iss.title}</strong>
                    {iss.labels.length > 0 && (
                      <span className="b-issue-labels" style={{ marginLeft: 8 }}>
                        {iss.labels.map((l) => <span key={l} className="b-label-chip">{l}</span>)}
                      </span>
                    )}
                  </td>
                  <td><Badge>{ISSUE_STATUS_LABEL[iss.status]}</Badge></td>
                  <td className={`b-prio-${iss.priority}`}>{iss.priority.toUpperCase()}</td>
                  <td>{iss.assignee_name ?? <span className="muted">미배정</span>}</td>
                  <td className="small muted">{iss.build_name ? `Build ${iss.build_name}` : '백로그'}{iss.item_title ? ` · ${iss.item_title}` : ''}</td>
                  <td className={overdue ? 'b-overdue small' : 'muted small'}>{iss.due_date ? fmtDate(iss.due_date) : '–'}</td>
                </tr>
              );
            })}
          </DataTable>
        )
      )}

      {issuesQ.hasNextPage && (
        <div style={{ textAlign: 'center', marginTop: 16 }}>
          <Button disabled={issuesQ.isFetchingNextPage} onClick={() => void issuesQ.fetchNextPage()}>
            {issuesQ.isFetchingNextPage ? '불러오는 중…' : `더 보기 (지금 ${issues.length}개)`}
          </Button>
        </div>
      )}

      {creating && (
        <IssueCreateDialog
          defaultBuildId={view === 'backlog' ? null : effectiveBuildId}
          onClose={() => setCreating(false)}
          onCreated={(newId, buildId) => { showCreated(buildId ?? null); openIssue(newId); }}
        />
      )}
      {drawerIssueId !== null && <IssueDrawer key={drawerIssueId} issueId={drawerIssueId} onClose={closeDrawer} />}
      {reassignOpen && <ReassignIssuesDialog onClose={() => setReassignOpen(false)} />}
    </div>
  );
}

function BoardColumn({ status, items, onOpen }: { status: IssueStatus; items: IssueDetailRow[]; onOpen: (id: number) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${status}` });
  return (
    <section ref={setNodeRef} className={`b-board-col${isOver ? ' b-col-over' : ''}`} aria-label={ISSUE_STATUS_LABEL[status]}>
      <div className="b-col-head">
        <span>{ISSUE_STATUS_LABEL[status]}</span>
        <span className="b-col-count">{items.length}</span>
      </div>
      <SortableContext items={items.map((x) => String(x.id))} strategy={verticalListSortingStrategy}>
        {items.map((iss) => <SortableIssueCard key={iss.id} issue={iss} onOpen={onOpen} />)}
      </SortableContext>
      {items.length === 0 && <p className="muted small" style={{ textAlign: 'center', padding: '16px 0' }}>비어 있음</p>}
    </section>
  );
}

function SortableIssueCard({ issue, onOpen }: { issue: IssueDetailRow; onOpen: (id: number) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: String(issue.id) });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const overdue = issue.due_date && issue.status !== 'done' && issue.status !== 'canceled' && issue.due_date < new Date().toISOString().slice(0, 10);

  return (
    <article
      ref={setNodeRef}
      style={style}
      className={`b-issue-card${isDragging ? ' b-dragging' : ''}`}
      onClick={() => onOpen(issue.id)}
    >
      <div className="b-issue-card-top">
        <span className="row gap">
          <button
            type="button"
            className="b-drag-handle"
            aria-label={`ISSUE-${issue.id} 이동`}
            onClick={(e) => e.stopPropagation()}
            {...attributes}
            {...listeners}
          >
            <GripVertical size={14} />
          </button>
          <span>ISSUE-{issue.id}</span>
        </span>
        <span className={`b-prio-${issue.priority}`}>{issue.priority.toUpperCase()}</span>
      </div>
      <div className="b-issue-title">{issue.title}</div>
      {issue.labels.length > 0 && (
        <div className="b-issue-labels">
          {issue.labels.slice(0, 4).map((l) => <span key={l} className="b-label-chip">{l}</span>)}
        </div>
      )}
      <div className="b-issue-meta">
        <span className="row gap">
          {issue.assignee_name ? (
            <>
              <Avatar name={issue.assignee_name} />
              <span>{issue.assignee_name}</span>
              {issue.assignee_status && issue.assignee_status !== 'active' && <AlertTriangle size={12} color="var(--danger)" />}
            </>
          ) : <span>미배정</span>}
        </span>
        <span className="row gap">
          {(issue.open_blocker_count ?? 0) > 0 && <span className="b-blocked" title={`끝나지 않은 선행 이슈 ${issue.open_blocker_count}개`}><Ban size={12} /> 막힘</span>}
          {issue.spec_link_count > 0 && <span title="연결된 기획서"><Link2 size={12} /> {issue.spec_link_count}</span>}
          {issue.due_date && <span className={overdue ? 'b-overdue' : ''}>{fmtDate(issue.due_date)}</span>}
        </span>
      </div>
      {issue.item_id && issue.item_title && (
        <div className="small muted" onClick={(e) => e.stopPropagation()}>
          <Link to={`/items/${issue.item_id}`}>ITEM-{issue.item_id} {issue.item_title}</Link>
        </div>
      )}
    </article>
  );
}
