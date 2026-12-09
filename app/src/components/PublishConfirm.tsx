import { useCallback } from 'react';
import { ApiError, rpc } from '../lib/api';
import { emitAppEvent } from '../lib/events';
import { useRefresh } from '../lib/queries';
import { useAsk, useToast } from './ui';
import { Badge } from './ui/index';

interface PublishInput { docId: number; revNo: number; nextVersion: number; ai?: boolean }

export function usePublishConfirm() {
  const ask = useAsk();
  const toast = useToast();
  const refresh = useRefresh();
  return useCallback(async ({ docId, revNo, nextVersion, ai }: PublishInput) => {
    const result = await ask({
      title: `r${revNo} → v${nextVersion} 확정`,
      message: <>저장된 초안 r{revNo}을 확정합니다.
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
