import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthProvider';
import { rpc, select } from '../../lib/api';
import { useAsk, useRun, ErrorBox } from '../ui';
import { Button, Card } from '../ui/index';
import { openExternal } from '../../lib/native';

export function ItemExternalLink({ itemId, writable }: { itemId: number; writable: boolean }) {
  const { offline } = useAuth();
  const link = useQuery({ queryKey: ['items', itemId, 'external'], enabled: !offline,
    queryFn: () => select<{ external_url: string | null; external_key: string | null }>((s) => s.from('build_items')
      .select('external_url,external_key').eq('id', itemId).single()) });
  const ask = useAsk();
  const run = useRun();
  if (offline) return null;
  const edit = async () => {
    const value = await ask({ title: '외부 이슈 링크', fields: [
      { name: 'url', label: 'HTTPS 주소', initial: link.data?.external_url ?? '' },
      { name: 'key', label: '이슈 키', initial: link.data?.external_key ?? '' },
    ] });
    if (!value) return;
    await run(async () => {
      const url = String(value.url).trim();
      if (url) {
        let parsed: URL;
        try { parsed = new URL(url); } catch { throw new Error('유효한 HTTPS 주소를 입력하세요.'); }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || /\s|\\/.test(url)) {
          throw new Error('유효한 HTTPS 주소를 입력하세요.');
        }
      }
      await rpc('set_item_external_link', { p_item_id: itemId, p_url: url || null, p_key: String(value.key).trim() || null });
      return true;
    }, '외부 이슈 링크를 저장했습니다.');
    await link.refetch();
  };
  return <Card>
    <h2>외부 이슈</h2>
    {link.error && <ErrorBox error={link.error} />}
    <div className="row gap wrap">
      {link.data?.external_url ? <Button onClick={() => void run(() => openExternal(link.data!.external_url!))}>
        {link.data.external_key ?? '외부 이슈 열기'} ↗
      </Button> : link.data?.external_key ? <span>{link.data.external_key}</span> : <span className="muted">등록된 링크 없음</span>}
      {writable && link.isSuccess && <Button onClick={() => void edit()}>{link.data.external_url || link.data.external_key ? '편집' : '링크 등록'}</Button>}
    </div>
  </Card>;
}
