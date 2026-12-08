import { useState } from 'react';
import { Link } from 'react-router';
import { useChangeLog } from '../lib/queries';
import { fmtDateTime } from '../lib/format';
import type { ChangeLogRow } from '../lib/types';
import { Empty, ErrorBox, Loading } from '../components/ui';

const ACTION: Record<string, string> = {
  create: '생성', update: '수정', delete: '삭제', restore: '복원', move: '이동', status: '상태 변경',
  complete: '완료', reopen: '되돌림', carry_over: '이관', repin: '버전 갱신',
  assign_doc: '기획서 연결', unassign_doc: '기획서 연결 해제', assign_build: '빌드 배정', unassign_build: '미배정으로',
  save_revision: '저장', publish: '확정', approve_user: '승인', set_role: '역할 변경', set_status: '계정 상태',
  reset_password: '비밀번호 재설정', app_meta: '운영 설정', signup_code: '가입 코드',
};

function entityLink(r: ChangeLogRow): string | null {
  if (r.entity_type === 'item') return `/items/${r.entity_id}`;
  if (r.entity_type === 'document' || r.entity_type === 'revision') return r.document_id ? `/docs/${r.document_id}` : null;
  if (r.entity_type === 'build') return `/builds/${r.entity_id}`;
  if (r.build_id) return `/builds/${r.build_id}`;
  if (r.document_id) return `/docs/${r.document_id}`;
  return null;
}

export function ChangeList({ rows }: { rows: ChangeLogRow[] }) {
  if (!rows.length) return <Empty>변경 이력이 없습니다.</Empty>;
  return (
    <ul className="changes">
      {rows.map((r) => {
        const to = entityLink(r);
        return (
          <li key={r.id}>
            <span className="when">{fmtDateTime(r.at)}</span>
            <span className="who">{r.actor_name ?? '시스템'}</span>
            <span className={`act a-${r.action}`}>{ACTION[r.action] ?? r.action}</span>
            <span className="what">{to ? <Link to={to}>{r.summary}</Link> : r.summary}</span>
            {r.reason && <span className="why">사유: {r.reason}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export function HistoryPage() {
  const [limit, setLimit] = useState(200);
  const [q, setQ] = useState('');
  const log = useChangeLog({ limit });
  const rows = (log.data ?? []).filter((r) => !q || `${r.summary} ${r.reason ?? ''} ${r.actor_name ?? ''}`.includes(q));
  return (
    <div className="page">
      <h1>변경 이력</h1>
      <p className="muted small">모든 쓰기 동작이 사유와 함께 남습니다. 이력은 고치거나 지울 수 없습니다.</p>
      <div className="toolbar"><input placeholder="내용·사유·사람으로 거르기" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {log.isLoading ? <Loading /> : log.error ? <ErrorBox error={log.error} /> : <ChangeList rows={rows} />}
      {(log.data?.length ?? 0) >= limit && <button onClick={() => setLimit(limit + 300)}>더 보기</button>}
    </div>
  );
}
