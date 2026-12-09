import { useCallback } from 'react';
import { ApiError, rpc, select } from '../lib/api';
import { fetchOpenQuestions, fetchRevisionReviews, summarizeChecks, type PublishChecks } from '../lib/queries/v040';
import { emitAppEvent } from '../lib/events';
import { useRefresh } from '../lib/queries';
import { useAsk, useToast } from './ui';
import { Badge } from './ui/index';

interface PublishInput { docId: number; revNo: number; nextVersion: number; ai?: boolean }

// 확정 전 확인 (v0.4.0): 미해결 질문과 검토 상태를 보여 준다. 확정은 막지 않는다. 확인에 실패하면 경고 없이 진행한다.
export async function loadPublishChecks(docId: number, revNo: number): Promise<PublishChecks | null> {
  try {
    const [rev, questions, reviews] = await Promise.all([
      select<{ id: number } | null>((s) => s.from('doc_revisions').select('id').eq('document_id', docId).eq('rev_no', revNo).maybeSingle()),
      fetchOpenQuestions(docId),
      fetchRevisionReviews(docId),
    ]);
    return summarizeChecks(questions, reviews, rev?.id ?? null);
  } catch {
    return null;
  }
}

export function PublishWarnings({ checks }: { checks: PublishChecks | null }) {
  if (!checks || (!checks.openQuestions && !checks.pending.length && !checks.changesRequested.length && !checks.approved.length)) return null;
  const warn = checks.openQuestions > 0 || checks.pending.length > 0 || checks.changesRequested.length > 0;
  return <div className={warn ? 'v040-publish-warn' : 'small muted'} role={warn ? 'alert' : undefined}>
    {warn && <strong>확정 전에 확인하세요 (확정은 그대로 할 수 있습니다)</strong>}
    <ul>
      {checks.openQuestions > 0 && <li>미해결 질문 {checks.openQuestions}개가 남아 있습니다.</li>}
      {checks.changesRequested.length > 0 && <li>수정 요청: {checks.changesRequested.join(', ')}</li>}
      {checks.pending.length > 0 && <li>검토 대기: {checks.pending.join(', ')}</li>}
      {checks.approved.length > 0 && <li>승인: {checks.approved.join(', ')}</li>}
    </ul>
  </div>;
}

export function usePublishConfirm() {
  const ask = useAsk();
  const toast = useToast();
  const refresh = useRefresh();
  return useCallback(async ({ docId, revNo, nextVersion, ai }: PublishInput) => {
    const checks = await loadPublishChecks(docId, revNo);
    const result = await ask({
      title: `r${revNo} → v${nextVersion} 확정`,
      message: <>저장된 초안 r{revNo}을 확정합니다.
        <PublishWarnings checks={checks} />
        {ai && <p className="a-ai-notice"><Badge tone="info">AI 초안</Badge> 차이를 검토한 뒤 확인 항목을 선택하세요.</p>}</>,
      fields: [
        { name: 'reason', label: '확정 사유 (선택, 무엇이 바뀌었나)', type: 'textarea' },
        ...(ai ? [{ name: 'compared', label: '비교 화면을 확인했습니다', type: 'checkbox' as const, required: true }] : []),
      ],
    });
    if (!result || (ai && !result.compared)) return false;
    try {
      const saved = await rpc<{ version_no: number }>('publish_document', { p_id: docId, p_rev_no: revNo, p_publish_note: String(result.reason ?? '').trim() || null });
      emitAppEvent({ type: 'doc:published', docId, version: saved.version_no });
      toast(`v${saved.version_no}로 확정했습니다.`);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PT409') void refresh(['document', 'revision', 'item']);
      toast(error instanceof Error ? error.message : String(error), 'err');
      return false;
    }
    void refresh(['document', 'revision', 'item']);
    return true;
  }, [ask, refresh, toast]);
}
