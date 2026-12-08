import { lazy, Suspense } from 'react';
import type { DiffSlotProps } from '../lib/types';
import { Loading } from '../components/ui';

const CanvasDiffView = lazy(() => import('../canvas/CanvasDiffView'));

export function CanvasDiff(props: DiffSlotProps) {
  return (
    <Suspense fallback={<Loading label="캔버스 비교 불러오는 중…" />}>
      <CanvasDiffView {...props} />
    </Suspense>
  );
}
