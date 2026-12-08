import { lazy, Suspense } from 'react';
import type { DocSlotProps } from '../lib/types';
import { RevisionBody } from './RevisionBody';
import { Loading } from './ui';

const CanvasViewer = lazy(() => import('../canvas/CanvasViewer'));

// 레인 B는 문서 종류별 본문을 여기서 선택한다.
export function DocBody(props: DocSlotProps) {
  if (props.doc.kind === 'canvas') {
    return (
      <Suspense fallback={<Loading label="캔버스 뷰어 불러오는 중…" />}>
        <CanvasViewer {...props} />
      </Suspense>
    );
  }
  return <RevisionBody title={props.revision.title} content={props.revision.content} />;
}
