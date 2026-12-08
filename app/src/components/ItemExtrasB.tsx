import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import type { BuildItem, IssueDetailRow } from '../lib/types';
import { ISSUE_STATUS_LABEL } from '../lib/queries/laneB';
import { select } from '../lib/api';
import { useAuth } from '../auth/AuthProvider';
import { Badge, Button, Card, EmptyState, ProgressBar } from './ui/index';
import { IssueCreateDialog } from '../issues/IssueCreateDialog';
import { IssueDrawer } from '../issues/IssueDrawer';

export function ItemExtrasB({ item }: { item: BuildItem }) {
  const { canParticipate } = useAuth();
  const issuesQ = useQuery({
    queryKey: ['issues', 'by-item', item.id],
    queryFn: async () => {
      const rows = await select<IssueDetailRow[]>((s) =>
        s.from('v_issues').select('*').eq('item_id', item.id).is('deleted_at', null).order('sort_key'));
      return Array.isArray(rows) ? rows : [];
    },
  });
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);

  const list = issuesQ.data ?? [];
  const done = list.filter((i) => i.status === 'done' || i.status === 'canceled').length;
  const frozen = item.build_status === 'done' || item.build_status === 'archived';

  return (
    <Card className="b-item-issues">
      <div className="page-head">
        <h3>연결 이슈 ({done} / {list.length})</h3>
        {canParticipate && !frozen && item.build_id && (
          <Button variant="primary" onClick={() => setCreating(true)}><Plus size={14} /> 이슈 추가</Button>
        )}
      </div>
      {list.length > 0 && <ProgressBar value={done} max={list.length} label="항목 이슈 진행률" />}
      {list.length === 0 ? (
        <EmptyState>이 항목에 연결된 이슈가 없습니다.</EmptyState>
      ) : (
        <table className="table" style={{ marginTop: 8 }}>
          <thead><tr><th>코드</th><th>제목</th><th>상태</th><th>우선순위</th><th>담당자</th></tr></thead>
          <tbody>
            {list.map((iss) => (
              <tr key={iss.id} style={{ cursor: 'pointer' }} onClick={() => setOpenId(iss.id)}>
                <td className="muted small">ISSUE-{iss.id}</td>
                <td>{iss.title}</td>
                <td><Badge>{ISSUE_STATUS_LABEL[iss.status] ?? iss.status}</Badge></td>
                <td className={`b-prio-${iss.priority ?? 'p2'}`}>{(iss.priority ?? 'p2').toUpperCase()}</td>
                <td className="small">{iss.assignee_name ?? '미배정'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {creating && (
        <IssueCreateDialog
          defaultBuildId={item.build_id}
          defaultItemId={item.id}
          onClose={() => setCreating(false)}
          onCreated={(id) => setOpenId(id)}
        />
      )}
      {openId !== null && <IssueDrawer issueId={openId} onClose={() => setOpenId(null)} />}
    </Card>
  );
}
