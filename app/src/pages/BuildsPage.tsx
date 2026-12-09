import { Link, useNavigate } from 'react-router';
import { CalendarDays, Kanban, Plus } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useItemCounts, useBuilds, useRefresh } from '../lib/queries';
import { rpc } from '../lib/api';
import { fmtDate } from '../lib/format';
import { BuildStatusBadge, ErrorBox, Loading, useAsk, useRun, useToast } from '../components/ui';
import { Badge, Button, Card, EmptyState, ProgressBar, StatNumber } from '../components/ui/index';

function dDayText(targetDate: string | null): string | null {
  if (!targetDate) return null;
  const diff = Math.ceil((Date.parse(targetDate) - Date.now()) / 86400000);
  if (diff === 0) return 'D-Day';
  return diff > 0 ? `D-${diff}` : `D+${Math.abs(diff)}`;
}

export function BuildsPage() {
  const builds = useBuilds();
  const items = useItemCounts();
  const { canEdit } = useAuth();
  const ask = useAsk();
  const run = useRun();
  const toast = useToast();
  const refresh = useRefresh();
  const nav = useNavigate();

  const create = async () => {
    const latest = builds.data?.[0];
    const r = await ask({
      title: '새 빌드', fields: [
        { name: 'name', label: '빌드 이름', required: true, placeholder: '0.0.4', help: '숫자.숫자.숫자, 필요하면 -접미사 (예: 0.1.0-hotfix)' },
        { name: 'title', label: '제목' },
        { name: 'description', label: '설명', type: 'textarea' },
        { name: 'start', label: '시작일 (선택)', type: 'date' },
        { name: 'target', label: '목표일', type: 'date' },
        ...(latest ? [{ name: 'copy', label: `${latest.name}의 카테고리 복사`, type: 'checkbox' as const, initial: true }] : []),
      ],
    });
    if (!r) return;
    const id = await run(() => rpc<number>('create_build', {
      p_name: r.name, p_title: r.title || '', p_description: r.description || '', p_target_date: r.target || null,
      p_copy_categories_from: r.copy && latest ? latest.id : null,
    }), '빌드를 만들었습니다.');
    if (id && r.start) {
      // 시작일은 v0.3 update_build_v2로 넣는다 (create_build 시그니처는 그대로 둔다)
      if (r.target && String(r.start) > String(r.target)) toast('시작일이 목표일보다 늦어 시작일은 비워 두었습니다.', 'err');
      else await run(() => rpc('update_build_v2', { p: { id, start_date: r.start } }));
    }
    if (id) { refresh('build'); nav(`/builds/${id}`); }
  };

  if (builds.isLoading) return <Loading />;
  if (builds.error) return <ErrorBox error={builds.error} />;
  const list = builds.data ?? [];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>빌드 관리</h1>
          <p className="muted small">빌드(스프린트)별 항목 진행률과 확정 기획서 기준을 관리합니다.</p>
        </div>
        {canEdit && <Button variant="primary" onClick={create}><Plus size={16} /> 새 빌드</Button>}
      </div>
      {list.length === 0 ? (
        <EmptyState>등록된 빌드가 없습니다.</EmptyState>
      ) : (
        <div className="b-build-grid">
          {list.map((b) => {
            const its = (items.data ?? []).filter((i) => i.build_id === b.id);
            const done = its.filter((i) => i.status !== 'todo' && i.status !== 'in_progress').length;
            const dday = b.status === 'planned' || b.status === 'active' ? dDayText(b.target_date) : null;
            return (
              <Card key={b.id} className="b-build-card">
                <div className="b-build-card-head">
                  <Link to={`/builds/${b.id}`} className="big-link">Build {b.name}</Link>
                  <div className="row gap">
                    {dday && <Badge tone={dday.startsWith('D+') ? 'danger' : 'info'}>{dday}</Badge>}
                    <BuildStatusBadge s={b.status} />
                  </div>
                </div>
                {b.title && <div>{b.title}</div>}
                {b.first_done_at && b.status === 'active' && <Badge tone="warn">되돌림 · 관리자 전용</Badge>}
                <div className="b-stat-row">
                  <span className="muted small">항목 처리</span>
                  <span><StatNumber>{done}</StatNumber> / {its.length}</span>
                </div>
                <ProgressBar value={done} max={its.length} label={`Build ${b.name} 진행률`} />
                <div className="row gap" style={{ justifyContent: 'space-between', marginTop: 4 }}>
                  <span className="muted small row gap">
                    <CalendarDays size={13} /> {b.target_date ? fmtDate(b.target_date) : '목표일 없음'}
                    {b.closed_at && ` · 완료 ${fmtDate(b.closed_at)}`}
                  </span>
                  <Link className="small row gap" to={`/builds/${b.id}/board`}><Kanban size={13} /> 보드</Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
