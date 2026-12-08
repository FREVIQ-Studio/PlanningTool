import { useCallback } from 'react';
import { ApiError, rpc } from '../lib/api';
import { emitAppEvent } from '../lib/events';
import { useRefresh } from '../lib/queries';
import { useAsk, useToast } from './ui';

interface PublishInput { docId: number; revNo: number; nextVersion: number; ai?: boolean }

export function usePublishConfirm() {
  const ask = useAsk();
  const toast = useToast();
  const refresh = useRefresh();
  return useCallback(async ({ docId, revNo, nextVersion, ai }: PublishInput) => {
    const result = await ask({
      title: `r${revNo} → v${nextVersion} 확정`,
      message: <>저장된 초안 r{revNo}을 확정합니다. 그 사이 다른 저장이 있으면 화면을 갱신합니다. 빌드에 고정된 버전은 유지됩니다.
        {ai && <p className="banner warn">AI가 작성한 초안입니다. 확정 전에 확정본과 비교하세요.</p>}</>,
      fields: [
        { name: 'reason', label: '확정 사유 (무엇이 바뀌었나)', type: 'textarea', required: true },
        ...(ai ? [{ name: 'compared', label: '비교 화면을 확인했습니다', type: 'checkbox' as const, required: true }] : []),
      ],
    });
    if (!result || (ai && !result.compared)) return false;
    try {
      const saved = await rpc<{ version_no: number }>('publish_document', { p_id: docId, p_rev_no: revNo, p_publish_note: result.reason });
      emitAppEvent({ type: 'doc:published', docId, version: saved.version_no });
      toast(`v${saved.version_no}로 확정했습니다.`);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PT409') void refresh();
      toast(error instanceof Error ? error.message : String(error), 'err');
      return false;
    }
    void refresh();
    return true;
  }, [ask, refresh, toast]);
}
