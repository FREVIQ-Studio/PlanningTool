import { useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { rpc } from '../../lib/api';
import { useRefresh } from '../../lib/queries';
import { useAcknowledgment } from '../../lib/queries/laneA';
import { AckRoster } from '../../v040/AckRoster';
import { ErrorBox, useRun } from '../ui';
import { Badge, Button, Card } from '../ui/index';

export function Acknowledgment({ itemId = null, revisionId }: { itemId?: number | null; revisionId: number }) {
  const { offline, canParticipate, canEdit } = useAuth();
  const state = useAcknowledgment(itemId, revisionId);
  const run = useRun();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  if (offline || revisionId <= 0) return null;
  const perform = async (requested: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await run(() => rpc(requested ? 'request_item_ack' : itemId ? 'ack_item' : 'ack_document', {
        ...(itemId && { p_item_id: itemId }), p_revision_id: revisionId,
      }), requested ? '열람 확인을 요청했습니다.' : '열람 확인을 기록했습니다.');
      await refresh(['item', 'revision']);
    } finally { setBusy(false); }
  };
  return <Card>
    <h2>열람 확인</h2>
    {state.error && <ErrorBox error={state.error} />}
    {state.isPending && <p className="muted">확인 기록을 불러오는 중…</p>}
    {state.data && <>
      <div className="row gap wrap">
        {state.data.total !== null && <span>{state.data.total ? `직군 ${state.data.confirmed} / ${state.data.total}명 확인` : '확인 대상 직군 멤버 없음'}</span>}
        {state.data.mine && <Badge tone="ok">내 열람 확인 완료</Badge>}
        {canParticipate && !state.data.mine && <Button variant="primary" disabled={busy} onClick={() => void perform(false)}>읽었어요</Button>}
        {canEdit && itemId && <Button disabled={busy} onClick={() => void perform(true)}>확인 요청</Button>}
      </div>
      <AckRoster itemId={itemId} revisionId={revisionId} />
    </>}
  </Card>;
}
