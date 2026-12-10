import { useState } from 'react';
import { Link } from 'react-router';
import { useChangeLog } from '../lib/queries';
import { fmtDateTime } from '../lib/format';
import type { ChangeLogRow } from '../lib/types';
import { Empty, ErrorBox, Loading } from '../components/ui';
import { Badge, Button, Card, DataTable } from '../components/ui/index';
import { viaLabel } from '../v050/via';
import type { EssentialChangeRow } from '../v056/essentialChanges';

const ACTION: Record<string, string> = {
  create: '생성', update: '수정', delete: '삭제', restore: '복원', move: '이동', status: '상태 변경',
  complete: '완료', reopen: '되돌림', carry_over: '이관', repin: '버전 갱신',
  assign_doc: '기획서 연결', unassign_doc: '기획서 연결 해제', assign_build: '빌드 배정', unassign_build: '미배정으로',
  save_revision: '저장', publish: '확정', approve_user: '승인', set_role: '역할 변경', set_status: '계정 상태',
  reset_password: '비밀번호 재설정', app_meta: '운영 설정', signup_code: '가입 코드',
  ack: '열람 확인', purge_orphans: '고아 첨부 정리', comment: '댓글', comment_resolve: '질문 상태',
  comment_delete: '댓글 삭제', set_delegate: 'AI 위임자 변경', cli_login: 'CLI 로그인 승인', set_ai_grants: 'AI 능력 변경',
  // v0.5.6: 영문 그대로 보이던 동작
  issue_create: '이슈 생성', issue_update: '이슈 수정', issue_move: '이슈 상태', issue_build: '이슈 빌드 변경',
  issue_reassign: '이슈 담당자', issue_delete: '이슈 삭제', issue_link_spec: '이슈 기획서 연결', issue_unlink_spec: '이슈 기획서 해제',
  issue_repin_spec: '이슈 기획서 갱신', issue_dependency: '이슈 선후 관계', set_doc_plan: '담당·마감', review_request: '검토 요청',
  review_decide: '검토 결정', review_cancel: '검토 취소', reorder: '순서 변경', lease_take_over: '편집 넘겨받기',
  delete_user: '사용자 삭제', feature_toggle: '기능 설정',
};

function entityLink(r: ChangeLogRow): string | null {
  if (r.entity_type === 'item') return `/items/${r.entity_id}`;
  if (r.entity_type === 'document' || r.entity_type === 'revision') return r.document_id ? `/docs/${r.document_id}` : null;
  if (r.entity_type === 'build') return `/builds/${r.entity_id}`;
  if (r.entity_type === 'issue') return `/issues/${r.entity_id}`;
  if (r.build_id) return `/builds/${r.build_id}`;
  if (r.document_id) return `/docs/${r.document_id}`;
  return null;
}

export function ChangeList({ rows }: { rows: EssentialChangeRow[] }) {
  if (!rows.length) return <Empty>변경 이력이 없습니다.</Empty>;
  return (
    <ul className="changes">
      {rows.map((r) => {
        const to = entityLink(r);
        return (
          <li key={r.id}>
            <span className="when">{fmtDateTime(r.at)}</span>
            <span className="who">{r.actor_name ?? '시스템'}</span>
            <span className="act"><ChangeBadge row={r} /></span>
            <span className="what">{to ? <Link to={to}>{r.summary}</Link> : r.summary}</span>
            {r.reason && <span className="why">사유: {r.reason}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function ChangeBadge({ row }: { row: EssentialChangeRow }) {
  const ai = row.by_ai === true || row.data?.by_ai === true;
  const tone = ai ? 'info' : ['publish', 'complete'].includes(row.action) ? 'ok' :
    ['create', 'save_revision'].includes(row.action) ? 'warn' : ['delete', 'comment_delete'].includes(row.action) ? 'danger' : 'neutral';
  const via = viaLabel(row.data);
  return <><Badge tone={tone}>{ai && 'AI · '}{row.label ?? (row.action === 'ack' && row.data?.requested ? '확인 요청' : ACTION[row.action] ?? row.action)}</Badge>
    {via && <small className="muted via-label" title="작업 경로"> {via}</small>}</>;
}

export function HistoryPage() {
  const [limit, setLimit] = useState(200);
  const [q, setQ] = useState('');
  const [action, setAction] = useState('');
  const log = useChangeLog({ limit });
  const rows = (log.data ?? []).filter((r) => (!action || r.action === action) &&
    (!q || `${r.summary} ${r.reason ?? ''} ${r.actor_name ?? ''}`.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase())));
  return (
    <div className="page">
      <h1>변경 이력</h1>
      <Card>
        <div className="toolbar">
          <input aria-label="이력 검색" placeholder="내용·사유·사람 검색" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="동작 필터" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">모든 동작</option>
            {[...new Set((log.data ?? []).map((row) => row.action))].sort().map((value) =>
              <option key={value} value={value}>{ACTION[value] ?? value}</option>)}
          </select>
        </div>
        {log.isLoading ? <Loading /> : log.error ? <ErrorBox error={log.error} /> : rows.length === 0 ? <Empty>표시할 변경 이력이 없습니다.</Empty> :
          <DataTable columns={['시각', '동작', '내용', '작성자', '사유']}>
            {rows.map((row) => <tr key={row.id}>
              <td>{fmtDateTime(row.at)}</td><td><ChangeBadge row={row} /></td>
              <td>{entityLink(row) ? <Link to={entityLink(row)!}>{row.summary}</Link> : row.summary}</td>
              <td>{row.actor_name ?? '시스템'}</td><td>{row.reason ?? '—'}</td>
            </tr>)}
          </DataTable>}
        {(log.data?.length ?? 0) >= limit && <Button onClick={() => setLimit(limit + 300)}>더 보기</Button>}
      </Card>
    </div>
  );
}
