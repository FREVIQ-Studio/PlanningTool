import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CanvasDiffView from './CanvasDiffView';
import type { DocumentRow, Revision } from '../lib/types';

const doc = { id: 1, title: '로비 UI', kind: 'canvas' } as DocumentRow;

function makeRev(rev_no: number, elements: unknown[]): Revision {
  return {
    id: rev_no,
    document_id: 1,
    rev_no,
    title: '로비 UI',
    content: JSON.stringify({ pt_schema: 1, type: 'excalidraw', version: 2, elements, appState: {}, pt_files: {} }),
    change_note: null,
    created_at: '2026-12-09T00:00:00Z',
    created_by: 'u1',
    version_no: null,
    published_at: null,
    publish_note: null,
  };
}

describe('CanvasDiffView', () => {
  it('shows added, changed, and removed elements between two canvas revisions', () => {
    const from = makeRev(1, [
      { id: 'keep-1', type: 'rectangle', x: 0, y: 0, width: 100, height: 50, versionNonce: 1 },
      { id: 'edit-1', type: 'text', text: '이전 제목', versionNonce: 2 },
      { id: 'del-1', type: 'ellipse', x: 10, y: 10, width: 40, height: 40, versionNonce: 3 },
    ]);
    const to = makeRev(2, [
      { id: 'keep-1', type: 'rectangle', x: 0, y: 0, width: 100, height: 50, versionNonce: 1 },
      { id: 'edit-1', type: 'text', text: '새 제목', versionNonce: 9 },
      { id: 'add-1', type: 'frame', name: '메인 프레임', versionNonce: 4 },
    ]);

    render(<CanvasDiffView doc={doc} from={from} to={to} />);
    expect(screen.getByText('추가 +1')).toBeTruthy();
    expect(screen.getByText('변경 ~1')).toBeTruthy();
    expect(screen.getByText('삭제 -1')).toBeTruthy();
    expect(screen.getByText('메인 프레임')).toBeTruthy();
    expect(screen.getByText('새 제목')).toBeTruthy();
  });
});
