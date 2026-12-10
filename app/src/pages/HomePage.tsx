import { Link, useOutletContext } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, CalendarDays, ChevronRight, Plus, Search } from 'lucide-react';
import { useHome, useRecentChanges } from '../lib/queries';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { DISCIPLINE, ITEM_STATUS, fmtBytes, fmtDate } from '../lib/format';
import type { DashboardCardSpec, Discipline, ItemStatus } from '../lib/types';
import { ErrorBox, Loading } from '../components/ui';
import { AccentCard, Badge, Card, EmptyState, IconButton, ProgressBar, StatNumber } from '../components/ui/index';
import { ChangeList } from './HistoryPage';
import { laneACards } from '../dashboard/laneA';
import { DashboardActionB, laneBCards } from '../dashboard/laneB';
import { v3Cards } from '../v3/MyTasks';

export function HomePage() {
  const home = useHome();
  const recent = useRecentChanges();
  const { profile, isAdminRole, canEdit, canParticipate } = useAuth();
  const shell = useOutletContext<{ openSearch: () => void }>();
  const usage = useQuery({
    queryKey: ['usage'], enabled: isAdminRole,
    queryFn: () => rpc<{ db_bytes: number; db_limit_bytes: number; attachment_bytes: number; storage_limit_bytes: number }>('get_usage_admin'),
  });
  const badges = useQuery({
    queryKey: ['admin-badges'], enabled: isAdminRole,
    queryFn: () => rpc<{ pending_users: number; last_backup_at: string | null; signup_code_set: boolean }>('get_admin_badges'),
  });
  if (home.isLoading) return <Loading />;
  if (home.error || !home.data) return <ErrorBox error={home.error ?? '홈 데이터를 불러올 수 없습니다.'} />;
  const h = home.data;
  const current = h.current_build;
  const counts = current?.counts ?? {};
  const total = Object.values(counts).reduce((sum, value) => sum + (value ?? 0), 0);
  const done = (counts.done ?? 0) + (counts.dropped ?? 0) + (counts.carried_over ?? 0);
  const backupDays = badges.data?.last_backup_at ? (Date.now() - Date.parse(badges.data.last_backup_at)) / 86400000 : null;
  const cards = [...v3Cards, ...laneACards, ...laneBCards].filter((card) => !card.roles || (profile && card.roles.includes(profile.role)))
    .sort((a, b) => a.order - b.order);
  const render = (area: DashboardCardSpec['area']) => cards.filter((card) => card.area === area)
    .map(({ id, Component }) => <Component key={id} buildId={current?.id ?? null} />);
  const headline = current ? `Build ${current.name}${current.target_date ? ` · 목표일 ${fmtDate(current.target_date)}` : ''}` : '현재 개발 중인 빌드가 없습니다.';

  return <div className="page shell-dashboard">
    <header className="page-head">
      <div><h1>안녕하세요, {profile?.display_name ?? '팀원'}님</h1><p className="shell-dashboard-note">{headline}</p></div>
      <div className="actions">
        <IconButton label="검색" onClick={shell?.openSearch}><Search size={19} /></IconButton>
        {canEdit ? <Link className="btn primary ui-button" to="/docs?create=1"><Plus size={16} />새 기획서</Link>
          : <DashboardActionB buildId={current?.id ?? null} canParticipate={canParticipate} />}
      </div>
    </header>
    <div className="shell-dashboard-grid">
      <div className="shell-dashboard-hero">
        <AccentCard>
          <h2>현재 개발 빌드</h2>
          {current ? <>
            <div className="row gap"><Link className="big-link" to={`/builds/${current.id}`}>Build {current.name}</Link>
              <span className="ui-chip">개발 중</span></div>
            {current.title && <p>{current.title}</p>}
            <p><StatNumber>{done} / {total}</StatNumber> 처리</p>
            <ProgressBar value={done} max={total} label="개발 빌드 항목 진행률" />
            <p className="small">{(Object.keys(counts) as ItemStatus[]).map((status) => `${ITEM_STATUS[status]} ${counts[status]}`).join(' · ')}</p>
            {current.open_by_discipline && <div className="chips">{(Object.entries(current.open_by_discipline) as [Discipline, number][]).map(([disc, n]) =>
              <span key={disc} className="ui-chip">{DISCIPLINE[disc]} 미완료 {n}</span>)}</div>}
            {current.outdated > 0 && <p className="small">최신 확정본이 있는 항목 {current.outdated}개</p>}
            <Link className="row gap" to={`/builds/${current.id}`}>빌드 보기 <ArrowUpRight size={15} /></Link>
          </> : <p>개발 중인 빌드가 없습니다.</p>}
        </AccentCard>
        {render('hero')}
      </div>
      <div className="shell-dashboard-side">
        {render('side-top')}
        <Card>
          <h2 className="row gap"><CalendarDays size={16} /> 다음 예정 빌드</h2>
          {h.next_build ? <>
            <Link className="big-link" to={`/builds/${h.next_build.id}`}>Build {h.next_build.name}</Link>
            {h.next_build.title && <p>{h.next_build.title}</p>}
            <p className="muted small">항목 {h.next_build.items}개{h.next_build.target_date ? ` · 목표일 ${fmtDate(h.next_build.target_date)}` : ''}</p>
          </> : <EmptyState>예정된 빌드가 없습니다.</EmptyState>}
        </Card>
        {render('side-bottom')}
        <Card><h2>미배정 항목</h2><Link className="row gap" to="/unassigned"><StatNumber>{h.unassigned_count}</StatNumber>건 <ChevronRight size={16} /></Link></Card>
      </div>
      <div className="shell-dashboard-list">
        <Card>
          <div className="page-head"><h2>최근 변경</h2><Link className="small" to="/history">전체 보기</Link></div>
          {recent.isLoading ? <Loading /> : recent.error ? <ErrorBox error={recent.error} /> : <ChangeList rows={recent.data ?? []} />}
        </Card>
        {render('list')}
      </div>
      {cards.some((card) => card.area === 'chart-wide') && <div className="shell-dashboard-wide">{render('chart-wide')}</div>}
      {cards.some((card) => card.area === 'chart-narrow') && <div className="shell-dashboard-narrow">{render('chart-narrow')}</div>}
      <div className="shell-dashboard-extra">
        {render('extra')}
        {isAdminRole && <Card>
          <div className="page-head"><h2>운영</h2><Link className="small" to="/admin/ops">운영 보기</Link></div>
          <div className="row gap wrap">
            <Link to="/admin/users">승인 대기 {badges.data?.pending_users ?? 0}명</Link>
            <Badge tone={backupDays === null || backupDays >= 3 ? 'warn' : 'neutral'}>
              전체 백업 {badges.data?.last_backup_at ? fmtDate(badges.data.last_backup_at) : '기록 없음'}
            </Badge>
            {usage.data && <><span>DB {fmtBytes(usage.data.db_bytes)} / {fmtBytes(usage.data.db_limit_bytes)}</span>
              <span>첨부 {fmtBytes(usage.data.attachment_bytes)} / {fmtBytes(usage.data.storage_limit_bytes)}</span></>}
            {badges.data && !badges.data.signup_code_set && <Badge tone="warn">가입 코드 미설정</Badge>}
          </div>
        </Card>}
      </div>
    </div>
  </div>;
}
