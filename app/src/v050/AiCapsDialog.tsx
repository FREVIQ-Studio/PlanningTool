// v0.5.0 AI 능력 관리 (오너 결정 O1/O2): 기본은 모두 허용, 관리자가 앱이나 CLI에서 회수한다.
// AI의 실제 권한은 위임자 역할과 이 능력 목록 중 작은 쪽이다. 바꾼 내용은 사유와 함께 이력에 남는다.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { rpc } from '../lib/api';
import { Button, Dialog } from '../components/ui/index';
import { ErrorBox, Loading, useRun } from '../components/ui';
import '../components/HtmlPreview.css';

export const AI_CAPS: Array<{ key: string; label: string; group: string }> = [
  { key: 'doc.write', label: '기획서 초안 저장·메타', group: '기획서' },
  { key: 'doc.canvas', label: '캔버스 저장', group: '기획서' },
  { key: 'doc.publish', label: '확정', group: '기획서' },
  { key: 'doc.delete', label: '삭제·복원', group: '기획서' },
  { key: 'lease', label: '편집 임대', group: '기획서' },
  { key: 'attachment', label: '첨부 업로드', group: '기획서' },
  { key: 'comment', label: '댓글', group: '협업' },
  { key: 'review', label: '검토 요청·결정', group: '협업' },
  { key: 'ack', label: '열람 확인', group: '협업' },
  { key: 'notify', label: '알림 읽음', group: '협업' },
  { key: 'issue.write', label: '이슈 생성·수정', group: '이슈·일정' },
  { key: 'issue.delete', label: '이슈 삭제', group: '이슈·일정' },
  { key: 'calendar', label: '일정', group: '이슈·일정' },
  { key: 'build.write', label: '빌드·항목 편집', group: '빌드' },
  { key: 'build.bulk', label: '이관·일괄 재고정', group: '빌드' },
  { key: 'build.close', label: '빌드 마감', group: '빌드' },
  { key: 'admin.users', label: '사용자 관리', group: '관리' },
  { key: 'admin.settings', label: '설정·템플릿', group: '관리' },
  { key: 'admin.ops', label: '운영', group: '관리' },
  { key: 'profile', label: '내 프로필', group: '관리' },
];

interface Grant { user_id: string; display_name: string; capabilities: Array<{ capability: string; expires_at: string | null }> }

export function capDiff(before: string[], after: string[]) {
  return { grant: after.filter((c) => !before.includes(c)), revoke: before.filter((c) => !after.includes(c)) };
}

export function AiCapsDialog({ user, onClose }: { user: { id: string; display_name: string }; onClose: () => void }) {
  const run = useRun();
  const grants = useQuery({ queryKey: ['ai-grants'], queryFn: () => rpc<Grant[]>('list_ai_grants_admin') });
  const mine = grants.data?.find((g) => g.user_id === user.id);
  const now = Date.now();
  const current = (mine?.capabilities ?? []).filter((c) => !c.expires_at || Date.parse(c.expires_at) > now).map((c) => c.capability);
  const [sel, setSel] = useState<string[] | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => { if (mine && sel === null) setSel(current); }, [mine]); // eslint-disable-line react-hooks/exhaustive-deps
  const picked = sel ?? current;
  const { grant, revoke } = capDiff(current, picked);
  const toggle = (k: string) => setSel(picked.includes(k) ? picked.filter((x) => x !== k) : [...picked, k]);
  const save = async () => {
    await run(() => rpc('set_ai_grants_admin', { p: { user_id: user.id, grant, revoke, reason: reason.trim() } }), 'AI 능력을 바꿨습니다.');
    await grants.refetch();
    onClose();
  };
  const groups = [...new Set(AI_CAPS.map((c) => c.group))];
  return <Dialog title={`${user.display_name} AI 능력`} onClose={onClose} wide footer={<>
    <Button onClick={() => setSel(AI_CAPS.map((c) => c.key))}>모두 허용</Button>
    <Button onClick={() => setSel([])}>모두 회수</Button>
    <Button onClick={onClose}>취소</Button>
    <Button variant="primary" disabled={(!grant.length && !revoke.length) || reason.trim().length < 2} onClick={save}>저장</Button>
  </>}>
    {grants.isLoading && <Loading />}
    {grants.error && <ErrorBox error={grants.error} />}
    <p className="muted small">AI의 실제 권한은 위임자의 역할과 여기서 켠 능력 중 작은 쪽입니다. AI가 한 모든 작업은 이력에 AI 표시로 남습니다.</p>
    {groups.map((g) => <fieldset key={g} className="ai-caps-group">
      <legend>{g}</legend>
      {AI_CAPS.filter((c) => c.group === g).map((c) => <label key={c.key} className="ai-caps-item">
        <input type="checkbox" checked={picked.includes(c.key)} onChange={() => toggle(c.key)} /> {c.label} <code className="muted small">{c.key}</code>
      </label>)}
    </fieldset>)}
    <label className="field"><span>사유 (2자 이상)</span><textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    {(grant.length > 0 || revoke.length > 0) && <p className="small">허용 {grant.length}개 · 회수 {revoke.length}개</p>}
  </Dialog>;
}
