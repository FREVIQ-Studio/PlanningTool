import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthProvider';
import { rpc } from '../../lib/api';
import { fmtBytes } from '../../lib/format';
import { supabase } from '../../lib/supabase';
import { ErrorBox, useAsk, useRun, useToast } from '../ui';
import { Button, Card } from '../ui/index';

interface Candidate { id: string | null; path: string }
interface Candidates { count: number; bytes: number; candidates: Candidate[] }
const args = (rows: Candidate[]) => ({
  p_ids: rows.flatMap((row) => row.id ? [row.id] : []),
  p_paths: rows.flatMap((row) => row.id ? [] : [row.path]),
});

export function OrphanCleanup() {
  const { isAdmin, isAdminRole, offline } = useAuth();
  const inventory = useQuery({ queryKey: ['a-orphan-attachments'], enabled: isAdminRole && !offline,
    queryFn: () => rpc<Candidates>('get_orphans_admin') });
  const [busy, setBusy] = useState(false);
  const ask = useAsk();
  const run = useRun();
  const toast = useToast();
  if (!isAdminRole || offline) return null;
  const cleanup = async () => {
    if (!inventory.data?.candidates.length || busy) return;
    const selected = inventory.data.candidates;
    if (!await ask({ title: '고아 첨부 정리', message: `오래된 미사용 첨부 최대 ${selected.length}개를 삭제합니다.`, danger: true, confirm: '정리' })) return;
    setBusy(true);
    try {
      await run(async () => {
        const claimed = await rpc<Candidate[]>('claim_orphans_admin', args(selected));
        if (!claimed.length) { toast('정리할 첨부가 바뀌었습니다.'); return; }
        const { error } = await supabase.storage.from('attachments').remove(claimed.map((row) => row.path));
        const removed = await rpc<number>('finish_orphans_admin', args(claimed));
        if (error || removed < claimed.length) {
          toast(`${removed}개 정리했습니다. 처리되지 않은 첨부는 선점 만료 후 다시 정리할 수 있습니다.`, 'err');
        } else toast(`${removed}개 정리했습니다.`);
      });
      await inventory.refetch();
    } finally { setBusy(false); }
  };
  return <Card>
    <h2>고아 첨부</h2>
    {inventory.error && <ErrorBox error={inventory.error} />}
    {inventory.isPending && <p className="muted">정리 대상을 확인하는 중…</p>}
    {inventory.data && <p>정리 대상 {inventory.data.count}개 · {fmtBytes(inventory.data.bytes)}</p>}
    {isAdmin && <Button variant="danger" disabled={busy || !inventory.data?.count} onClick={() => void cleanup()}>{busy ? '정리 중…' : '정리'}</Button>}
  </Card>;
}
