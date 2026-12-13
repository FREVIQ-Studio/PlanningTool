import { useMemo } from 'react';
import { useDocuments } from '../lib/queries';
import { ancestors } from '../lib/docTree';
import type { LinkDoc } from '../lib/docLink';

/** [[ 로 찾을 수 있는 기획서(삭제된 것과 지금 문서는 뺀다). 상위 경로를 함께 보여 같은 제목을 구분한다. */
export function useLinkDocs(exceptId: number): LinkDoc[] {
  const docs = useDocuments();
  return useMemo(() => {
    const rows = docs.data ?? [];
    return rows.filter((d) => !d.deleted_at && d.id !== exceptId)
      .map((d) => ({ id: d.id, title: d.title, path: ancestors(rows, d).map((p) => p.title).join(' › ') }));
  }, [docs.data, exceptId]);
}
