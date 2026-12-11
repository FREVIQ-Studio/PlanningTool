import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { rpc } from '../lib/api';
import { fmtBytes, fmtDateTime } from '../lib/format';
import { ErrorBox, useRun } from '../components/ui';
import { Card, ProgressBar } from '../components/ui/index';
import { OrphanCleanup } from '../components/laneA/OrphanCleanup';
import { ChatAdminOps } from '../chat/ChatSettings';

export function AdminOpsPage() {
  const { isAdmin, isAdminRole, meta, version } = useAuth();
  const usage = useQuery({ queryKey: ['usage'], enabled: isAdminRole, queryFn: () => rpc<Record<string, number>>('get_usage_admin') });
  const egress = useQuery({ queryKey: ['usage', 'egress'], enabled: isAdminRole,
    queryFn: () => rpc<{ bytes: number; limit_bytes: number }>('get_egress_estimate_admin') });
  const [f, setF] = useState({ workspace: '', min: '', latest: '', note: '' });
  const run = useRun();
  const qc = useQueryClient();
  useEffect(() => {
    if (meta) setF({ workspace: meta.workspace_name, min: meta.min_app_version, latest: meta.latest_app_version, note: meta.download_note });
  }, [meta]);
  if (!isAdminRole) return <div className="page"><ErrorBox error="관리자만 볼 수 있습니다." /></div>;
  const u = usage.data;
  const pct = (a: number, b: number) => `${((a / b) * 100).toFixed(1)}%`;
  const save = async () => {
    await run(() => rpc('update_app_meta', { p_workspace_name: f.workspace, p_min_app_version: f.min, p_latest_app_version: f.latest, p_download_note: f.note }), '저장했습니다.');
    qc.invalidateQueries({ queryKey: ['app_meta'] });
  };
  return (
    <div className="page">
      <h1>운영</h1>
      <div className="grid2">
        <Card>
          <h3>워크스페이스·앱 버전</h3>
          <label className="field"><span>워크스페이스 이름 (상단에 표시)</span><input readOnly={!isAdmin} value={f.workspace} onChange={(e) => setF({ ...f, workspace: e.target.value })} /></label>
          <label className="field"><span>최소 앱 버전 — 이보다 낮은 앱은 읽기만 가능</span><input readOnly={!isAdmin} value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></label>
          <label className="field"><span>최신 앱 버전</span><input readOnly={!isAdmin} value={f.latest} onChange={(e) => setF({ ...f, latest: e.target.value })} /></label>
          <label className="field"><span>설치 파일 위치 안내</span><textarea readOnly={!isAdmin} rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <p className="muted small">이 PC의 앱 버전: {version}. 최소 버전은 팀원이 새 설치 파일로 업데이트한 것을 확인한 뒤 올리세요.</p>
          {isAdmin && <button className="primary" onClick={save}>저장</button>}
        </Card>
        <Card>
          <h3>사용량 (Free 플랜 한도 대비)</h3>
          {u ? (
            <dl className="kv">
              <dt>DB</dt><dd className={u.db_bytes / u.db_limit_bytes > 0.7 ? 'warn-text' : ''}>{fmtBytes(u.db_bytes)} / {fmtBytes(u.db_limit_bytes)} ({pct(u.db_bytes, u.db_limit_bytes)})</dd>
              <dt className="a-meter"><ProgressBar label="DB 사용량" value={u.db_bytes} max={u.db_limit_bytes} /></dt><dd />
              <dt>첨부</dt><dd className={u.attachment_bytes / u.storage_limit_bytes > 0.7 ? 'warn-text' : ''}>{fmtBytes(u.attachment_bytes)} / {fmtBytes(u.storage_limit_bytes)} ({pct(u.attachment_bytes, u.storage_limit_bytes)})</dd>
              <dt className="a-meter"><ProgressBar label="첨부 사용량" value={u.attachment_bytes} max={u.storage_limit_bytes} /></dt><dd />
              <dt>예상 전송량</dt><dd>{egress.data ? `${fmtBytes(egress.data.bytes)} / 월 5GB` : '—'}</dd>
              {egress.data && <><dt className="a-meter"><ProgressBar label="예상 전송량" value={egress.data.bytes} max={egress.data.limit_bytes} /></dt><dd /></>}
              <dt>공식 전송량</dt><dd>Supabase 대시보드</dd>
              <dt>기획서</dt><dd>{u.documents}개 · 리비전 {u.revisions}개 · 첨부 {u.attachments}개</dd>
            </dl>
          ) : <p className="muted">불러오는 중…</p>}
          <h3>백업</h3>
          <p>마지막 백업: {meta?.last_backup_at ? fmtDateTime(meta.last_backup_at) : '기록 없음'}</p>
          <p className="muted small">백업은 운영 PC에서 <code>npm run backup</code>으로 실행합니다 (README 참고). 3일 넘게 백업이 없으면 홈에 경고가 표시됩니다.</p>
        </Card>
        <OrphanCleanup />
        <ChatAdminOps />
      </div>
    </div>
  );
}
