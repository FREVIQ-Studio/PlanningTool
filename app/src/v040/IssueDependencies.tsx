// 이슈 선후행 (v0.4.0): 이 이슈를 막는 선행 이슈와 이 이슈가 막는 후행 이슈. 순환은 서버가 막는다.
import { useState } from 'react';
import { Link } from 'react-router';
import { Ban, X } from 'lucide-react';
import { rpc } from '../lib/api';
import { useRefresh } from '../lib/queries';
import { ISSUE_STATUS_LABEL } from '../lib/queries/laneB';
import { useIssueDependencies, type IssueDependencyRow } from '../lib/queries/v040';
import type { IssueStatus } from '../lib/types';
import { ErrorBox, useRun } from '../components/ui';
import { Badge, Button } from '../components/ui/index';

// "ISSUE-12", "#12", "12" 모두 받는다
export function parseIssueRef(s: string): number | null {
  const m = /^(?:ISSUE-|#)?\s*([1-9]\d{0,14})$/i.exec(s.trim());
  return m ? Number(m[1]) : null;
}

const open = (s: IssueStatus) => s !== 'done' && s !== 'canceled';

export function IssueDependencies({ issueId, editable }: { issueId: number; editable: boolean }) {
  const deps = useIssueDependencies(issueId);
  const run = useRun();
  const refresh = useRefresh();
  const [ref, setRef] = useState('');
  const [rel, setRel] = useState<'blocker' | 'blocked'>('blocker');
  const rows = deps.data ?? [];
  const blockers = rows.filter((r) => r.blocked_id === issueId);
  const blocking = rows.filter((r) => r.blocker_id === issueId);
  const target = parseIssueRef(ref);

  const add = async () => {
    if (!target || target === issueId) return;
    const p = rel === 'blocker' ? { p_blocker_id: target, p_blocked_id: issueId } : { p_blocker_id: issueId, p_blocked_id: target };
    const ok = await run(() => rpc('add_issue_dependency', p), rel === 'blocker' ? `ISSUE-${target}을 선행 이슈로 연결했습니다.` : `ISSUE-${target}을 후행 이슈로 연결했습니다.`);
    if (ok !== undefined) { setRef(''); await refresh('issue'); }
  };
  const remove = async (r: IssueDependencyRow) => {
    const ok = await run(() => rpc('remove_issue_dependency', { p_blocker_id: r.blocker_id, p_blocked_id: r.blocked_id }), '연결을 끊었습니다.');
    if (ok !== undefined) await refresh('issue');
  };
  const line = (r: IssueDependencyRow, side: 'blocker' | 'blocked') => {
    const id = side === 'blocker' ? r.blocker_id : r.blocked_id;
    const title = side === 'blocker' ? r.blocker_title : r.blocked_title;
    const status = side === 'blocker' ? r.blocker_status : r.blocked_status;
    const deleted = side === 'blocker' ? r.blocker_deleted : r.blocked_deleted;
    return <li key={`${r.blocker_id}-${r.blocked_id}`}>
      <Link to={`/issues/${id}`} className={deleted ? 'muted' : ''}>ISSUE-{id} {title}</Link>{' '}
      <Badge tone={open(status) ? (side === 'blocker' ? 'warn' : 'neutral') : 'ok'}>{ISSUE_STATUS_LABEL[status]}</Badge>
      {editable && <button type="button" className="link small" aria-label={`ISSUE-${id} 연결 끊기`} onClick={() => void remove(r)}><X size={12} /></button>}
    </li>;
  };
  const openBlockers = blockers.filter((r) => open(r.blocker_status) && !r.blocker_deleted).length;

  return <div className="b-issue-section v040-deps">
    <h3>선후행 {openBlockers > 0 && <Badge tone="danger"><Ban size={12} /> 막힘 {openBlockers}</Badge>}</h3>
    {deps.error && <ErrorBox error={deps.error} />}
    <div className="small muted">선행 (먼저 끝나야 함)</div>
    {blockers.length ? <ul className="a-link-list">{blockers.map((r) => line(r, 'blocker'))}</ul> : <p className="small muted">없음</p>}
    <div className="small muted">후행 (이 이슈를 기다림)</div>
    {blocking.length ? <ul className="a-link-list">{blocking.map((r) => line(r, 'blocked'))}</ul> : <p className="small muted">없음</p>}
    {editable && <div className="row gap wrap">
      <select aria-label="관계" value={rel} onChange={(e) => setRel(e.target.value as 'blocker' | 'blocked')}>
        <option value="blocker">선행 이슈 추가</option>
        <option value="blocked">후행 이슈 추가</option>
      </select>
      <input aria-label="이슈 번호" placeholder="ISSUE-12" value={ref} onChange={(e) => setRef(e.target.value)} style={{ width: 120 }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} />
      <Button disabled={!target || target === issueId} onClick={() => void add()}>연결</Button>
    </div>}
  </div>;
}
