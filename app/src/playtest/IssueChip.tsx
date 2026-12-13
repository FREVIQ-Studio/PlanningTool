// 결과·피드백에 이어진 이슈 칩과 올리기 버튼
import { Bug, Link2 } from 'lucide-react';
import { Link } from 'react-router';
import { useAsk, useRun, useToast } from '../components/ui';
import { IconButton } from '../components/ui/index';
import { rpc } from '../lib/api';
import { ISSUE_STATUS_LABEL } from '../lib/queries/laneB';
import type { IssueStatus } from '../lib/types';

interface Target { playtest_item_id?: number; feedback_id?: number }

export function IssueChip({ target, label, issueId, title, status, deleted, canRaise, canWrite, onDone }: {
  target: Target; label: string; issueId: number | null; title: string | null; status: IssueStatus | null; deleted: boolean | null;
  canRaise: boolean; canWrite: boolean; onDone: () => void;
}) {
  const run = useRun();
  const ask = useAsk();
  const toast = useToast();
  const live = issueId !== null && !deleted;
  const closed = status === 'done' || status === 'canceled';
  const raise = async (extra: Record<string, unknown> = {}) => {
    const r = await run(() => rpc<{ issue_id: number; created: boolean }>('promote_playtest', { p: { ...target, ...extra } }));
    if (r) toast(`ISSUE-${r.issue_id}${r.created ? '로 올렸습니다.' : '에 이어졌습니다.'}`);
    onDone();
  };
  const link = async () => {
    const r = await ask({ title: '있는 이슈에 잇기', confirm: '잇기', fields: [{ name: 'id', label: '이슈 번호', required: true, placeholder: '예: 12 또는 ISSUE-12' }] });
    if (!r) return;
    const id = Number(/^(?:issue-)?(\d+)$/i.exec(String(r.id).trim())?.[1]);
    if (!id) { toast('이슈 번호를 숫자로 적으세요.', 'err'); return; }
    await raise({ issue_id: id });
  };
  return <span className="pt-issue">
    {live && <Link className={`pt-issue-link${closed ? ' closed' : ''}`} to={`/issues/${issueId}`} title={title ?? ''}>
      ISSUE-{issueId}{status && <span className="muted"> · {ISSUE_STATUS_LABEL[status]}</span>}</Link>}
    {canWrite && canRaise && (!live || closed) && <button type="button" className="pt-act" onClick={() => void raise(live ? { new_issue: true } : {})}
      title={live ? '닫힌 이슈와 별개로 새 이슈를 만듭니다' : '버그 이슈로 만듭니다'} aria-label={`${label} ${live ? '새 이슈로 올리기' : '이슈로 올리기'}`}>
      <Bug size={13} /> {live ? '새 이슈' : '이슈로 올리기'}</button>}
    {canWrite && !live && <IconButton label={`${label} 있는 이슈에 잇기`} onClick={() => void link()}><Link2 size={14} /></IconButton>}
  </span>;
}
