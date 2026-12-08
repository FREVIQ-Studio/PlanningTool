import { useState } from 'react';
import { rpc } from '../lib/api';
import { useInvalidateLaneB, useMembers } from '../lib/queries/laneB';
import { useRun } from '../components/ui';
import { Button, Dialog } from '../components/ui/index';

export function ReassignIssuesDialog({ onClose }: { onClose: () => void }) {
  const members = useMembers();
  const run = useRun();
  const invalidate = useInvalidateLaneB();

  const inactive = (members.data ?? []).filter((m) => m.status !== 'active' && !m.is_ai);
  const allHumans = (members.data ?? []).filter((m) => !m.is_ai);
  const activeHumans = allHumans.filter((m) => m.status === 'active');

  const [fromUser, setFromUser] = useState(inactive[0]?.id ?? '');
  const [toUser, setToUser] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!fromUser || !reason.trim() || saving) return;
    setSaving(true);
    const count = await run(() => rpc<number>('reassign_issues_admin', {
      p_from_user: fromUser, p_to_user: toUser || null, p_reason: reason.trim(),
    }), '담당자를 일괄 교체했습니다.');
    setSaving(false);
    if (count !== undefined) {
      invalidate();
      onClose();
    }
  };

  return (
    <Dialog
      title="담당자 일괄 교체 (관리자)"
      onClose={onClose}
      footer={<>
        <Button onClick={onClose}>취소</Button>
        <Button variant="primary" disabled={!fromUser || !reason.trim() || saving} onClick={submit}>교체</Button>
      </>}
    >
      <p className="small muted">진행 중인 빌드·백로그의 미완료 이슈 담당자를 한꺼번에 변경합니다.</p>
      <label className="field"><span>기존 담당자</span>
        <select value={fromUser} onChange={(e) => setFromUser(e.target.value)}>
          <option value="">선택…</option>
          {allHumans.map((m) => <option key={m.id} value={m.id}>{m.display_name} ({m.status})</option>)}
        </select>
      </label>
      <label className="field"><span>새 담당자</span>
        <select value={toUser} onChange={(e) => setToUser(e.target.value)}>
          <option value="">미배정으로 변경</option>
          {activeHumans.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>
      </label>
      <label className="field"><span>사유<em className="req">*</em></span>
        <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 담당자 변경 / 퇴사 인수인계" />
      </label>
    </Dialog>
  );
}
