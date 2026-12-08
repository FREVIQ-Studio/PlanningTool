import type { DocSlotProps } from '../lib/types';
import { RevisionBody } from './RevisionBody';

// 레인 B는 문서 종류별 본문을 여기서 선택한다.
export function DocBody({ revision }: DocSlotProps) {
  return <RevisionBody title={revision.title} content={revision.content} />;
}
