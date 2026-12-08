import type { ReactNode } from 'react';
import type { DocumentRow } from '../lib/types';

// 레인 B: 캔버스 편집기를 이 경계에 연결한다.
export function DocEditor({ markdown }: { doc: DocumentRow; markdown: ReactNode }) { return markdown; }
