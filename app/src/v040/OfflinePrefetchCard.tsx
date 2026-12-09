// 현재 빌드 오프라인 미리 받기 (v0.4.0). 진행 중·예정 빌드의 항목·기획서·고정 리비전을 암호화 오프라인 캐시에 담는다.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CloudDownload } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { fmtDateTime } from '../lib/format';
import { lastPrefetch, markPrefetch, prefetchCurrentBuilds } from '../lib/prefetch';
import { Button, Card } from '../components/ui/index';

export function OfflinePrefetchCard({ prefetch = prefetchCurrentBuilds }: { prefetch?: typeof prefetchCurrentBuilds }) {
  const qc = useQueryClient();
  const { profile, offline } = useAuth();
  const uid = profile?.id ?? '';
  const [state, setState] = useState<{ busy: boolean; done?: number; total?: number; msg?: string }>({ busy: false });
  const last = uid ? lastPrefetch(uid) : 0;
  const run = async () => {
    setState({ busy: true, done: 0, total: 0 });
    try {
      const plan = await prefetch(qc, (done, total) => setState({ busy: true, done, total }));
      if (uid) markPrefetch(uid);
      setState({ busy: false, msg: `항목 ${plan.items.length}개, 기획서 ${plan.documents.length}개, 리비전 ${plan.revisions.length}개를 받았습니다.` });
    } catch (e) {
      setState({ busy: false, msg: `받지 못했습니다: ${(e as Error).message.slice(0, 120)}` });
    }
  };
  return <Card className="settings-offline">
    <h3><CloudDownload size={16} /> 오프라인 미리 받기</h3>
    <p className="small muted">진행 중·예정 빌드의 항목과 고정된 기획서 본문을 이 PC의 암호화 캐시에 담아 인터넷이 끊겨도 읽을 수 있게 합니다. 12시간마다 자동으로도 받습니다.</p>
    <Button variant="primary" disabled={state.busy || offline || !uid} onClick={() => void run()}>
      {state.busy ? `받는 중… ${state.done ?? 0}/${state.total ?? 0}` : '현재 빌드 미리 받기'}
    </Button>
    <p className="small" role="status">{state.msg ?? (last ? `마지막으로 받은 시각 ${fmtDateTime(new Date(last).toISOString())}` : '아직 받은 적이 없습니다.')}</p>
  </Card>;
}
