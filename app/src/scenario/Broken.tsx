// 구조가 깨진 시나리오 원고(옛 앱이나 일반 마크다운 도구로 저장한 경우)를 마지막 정상 리비전으로 되돌린다.
// 0.8.0의 블록 편집기는 구조 주석을 통째로 버려 원고가 일반 문서로 바뀐다(former). 이때는 일반 편집기 위에 안내만 보인다.
// 이력은 그대로 두고 새 리비전으로 저장한다. 깨진 리비전에만 있는 글은 이력에서 복사할 수 있다.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { rpc, select } from '../lib/api';
import { useRefresh } from '../lib/queries';
import type { Revision } from '../lib/types';
import { Loading } from '../components/ui';
import { isScenario, scenarioMarker } from './model';

type Rev = Pick<Revision, 'id' | 'rev_no' | 'title' | 'content'>;

/** 구조 주석을 잃은 원고처럼 보이는지(회차 제목 바로 다음에 장면 제목). 맞을 때만 이전 리비전을 찾아본다 */
export const maybeFormer = (content: string) => /^\s*## [^\n]*\n+### /.test(content.replaceAll('\r\n', '\n'));

export function BrokenManuscript({ docId, head, canEdit, former = false }: { docId: number; head: Revision; canEdit: boolean; former?: boolean }) {
  const refresh = useRefresh();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const good = useQuery({
    queryKey: ['manuscript-good', docId, head.rev_no], gcTime: 0, staleTime: 0,
    queryFn: async () => (await select<Rev[]>((s) => s.from('doc_revisions').select('id,rev_no,title,content').eq('document_id', docId)
      .lt('rev_no', head.rev_no).like('content', `${scenarioMarker.trim()}%`).order('rev_no', { ascending: false }).limit(20))).find((r) => isScenario(r.content)) ?? null,
  });
  const restore = async (r: Rev) => {
    setBusy(true);
    setError('');
    try {
      await rpc('save_document', { p_id: docId, p_base_rev_no: head.rev_no, p_title: head.title, p_content: r.content, p_change_note: `시나리오 구조 복구: r${r.rev_no}의 원고로 되돌림` });
      refresh(['document', 'revision']);
      navigate(`/docs/${docId}`);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  if (former && (!good.data || !canEdit)) return null;
  return <div className={former ? undefined : 'page'}><div className="banner err" role="alert">
    <div>
      <b>{former ? `이 문서는 r${good.data!.rev_no}까지 시나리오 원고였습니다. 그 뒤 저장에서 회차·장면·메모 구조가 빠졌습니다.` : '원고의 회차·장면 구조가 깨져 집필 화면을 열 수 없습니다.'}</b>
      <p>옛 버전 Folio나 일반 마크다운 편집기로 저장하면 이렇게 됩니다. 저장된 글은 <Link to={`/docs/${docId}?view=review`}>검토 · 이력</Link>에 그대로 있습니다.</p>
      {good.isLoading ? <Loading /> : good.data && canEdit
        ? <><p>r{good.data.rev_no}의 원고로 되돌리면 다시 집필할 수 있습니다. 그 뒤에 저장된 글은 <Link to={`/docs/${docId}/diff?a=${good.data.id}&b=${head.id}`}>비교 화면</Link>에서 복사해 옮기세요.</p>
          <button type="button" className="primary" disabled={busy} onClick={() => void restore(good.data!)}>r{good.data.rev_no}로 되돌리기</button></>
        : <p>되돌릴 수 있는 리비전을 찾지 못했습니다.</p>}
      {error && <p>{error}</p>}
    </div>
  </div></div>;
}
