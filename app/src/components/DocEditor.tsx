import { lazy, Suspense, type ReactNode } from 'react';
import type { DocumentRow } from '../lib/types';
import { Loading } from './ui';

const CanvasEditor = lazy(() => import('../canvas/CanvasEditor'));

// 레인 B: 캔버스 편집기를 이 경계에 연결한다.
export function DocEditor({ doc, markdown }: { doc: DocumentRow; markdown: ReactNode }) {
  if (doc.kind === 'canvas') {
    return (
      <Suspense fallback={<Loading label="캔버스 편집기 불러오는 중…" />}>
        <CanvasEditor doc={doc} />
      </Suspense>
    );
  }
  return markdown;
}
