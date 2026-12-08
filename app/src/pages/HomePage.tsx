import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useHome } from '../lib/queries';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { DISCIPLINE, ITEM_STATUS, fmtBytes, fmtDate } from '../lib/format';
import type { Discipline, ItemStatus } from '../lib/types';
import { ErrorBox, Loading } from '../components/ui';
import { ChangeList } from './HistoryPage';

export function HomePage() {
  const home = useHome();
  const { isAdmin } = useAuth();
  const usage = useQuery({
    queryKey: ['usage'], enabled: isAdmin,
    queryFn: () => rpc<{ db_bytes: number; db_limit_bytes: number; attachment_bytes: number; storage_limit_bytes: number }>('get_usage_admin'),
  });
  const badges = useQuery({
    queryKey: ['admin-badges'], enabled: isAdmin,
    queryFn: () => rpc<{ pending_users: number; last_backup_at: string | null; signup_code_set: boolean }>('get_admin_badges'),
  });
  if (home.isLoading) return <Loading />;
  if (home.error) return <ErrorBox error={home.error} />;
  const h = home.data!;
  const cb = h.current_build;
  const counts = cb?.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
  const done = (counts.done ?? 0) + (counts.dropped ?? 0) + (counts.carried_over ?? 0);
  const backupDays = badges.data?.last_backup_at ? (Date.now() - new Date(badges.data.last_backup_at).getTime()) / 86400000 : null;

  return (
    <div className="page">
      <h1>홈</h1>
      <div className="grid2">
        <section className="card">
          <h3>현재 개발 빌드</h3>
          {cb ? (
            <>
              <Link to={`/builds/${cb.id}`} className="big-link">Build {cb.name}</Link> <span className="muted">{cb.title}</span>
              {cb.target_date && <div className="muted small">목표일 {fmtDate(cb.target_date)}</div>}
              <div className="progress"><div style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
              <div className="small">{done} / {total} 처리 · {(Object.keys(counts) as ItemStatus[]).map((s) => `${ITEM_STATUS[s]} ${counts[s]}`).join(' · ')}</div>
              {cb.open_by_discipline && <div className="chips">{(Object.entries(cb.open_by_discipline) as [Discipline, number][]).map(([d, n]) =>
                <span key={d} className={`badge disc-${d}`}>{DISCIPLINE[d]} 미완료 {n}</span>)}</div>}
              {cb.outdated > 0 && <div className="warn-line">최신 확정본보다 오래된 버전을 고정한 항목 {cb.outdated}개 — 빌드 화면에서 확인하세요.</div>}
            </>
          ) : <p className="muted">개발 중인 빌드가 없습니다.</p>}
        </section>
        <section className="card">
          <h3>다음 예정 빌드</h3>
          {h.next_build ? (
            <>
              <Link to={`/builds/${h.next_build.id}`} className="big-link">Build {h.next_build.name}</Link> <span className="muted">{h.next_build.title}</span>
              <div className="small">항목 {h.next_build.items}개{h.next_build.target_date && ` · 목표일 ${fmtDate(h.next_build.target_date)}`}</div>
            </>
          ) : <p className="muted">예정된 빌드가 없습니다.</p>}
          <h3 className="mt">미배정</h3>
          <Link to="/unassigned">{h.unassigned_count}건</Link> <span className="muted small">빌드·기획서·확정본이 없는 진행 항목</span>
        </section>
      </div>
      {isAdmin && (
        <section className="card admin-card">
          <h3>관리자</h3>
          <div className="row gap wrap">
            <span>승인 대기 <Link to="/admin/users">{badges.data?.pending_users ?? 0}명</Link></span>
            <span className={backupDays === null || backupDays > 7 ? 'warn-text' : ''}>
              마지막 백업 {badges.data?.last_backup_at ? `${fmtDate(badges.data.last_backup_at)} (${Math.floor(backupDays!)}일 전)` : '기록 없음'}
            </span>
            {usage.data && <>
              <span className={usage.data.db_bytes / usage.data.db_limit_bytes > 0.7 ? 'warn-text' : ''}>DB {fmtBytes(usage.data.db_bytes)} / {fmtBytes(usage.data.db_limit_bytes)}</span>
              <span className={usage.data.attachment_bytes / usage.data.storage_limit_bytes > 0.7 ? 'warn-text' : ''}>첨부 {fmtBytes(usage.data.attachment_bytes)} / {fmtBytes(usage.data.storage_limit_bytes)}</span>
            </>}
            {badges.data && !badges.data.signup_code_set && <span className="warn-text">가입 코드가 설정되지 않았습니다</span>}
          </div>
        </section>
      )}
      <section className="card">
        <h3>최근 변경 <Link to="/history" className="small">전체 보기</Link></h3>
        <ChangeList rows={h.recent_changes} />
      </section>
    </div>
  );
}
