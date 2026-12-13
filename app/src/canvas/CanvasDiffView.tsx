import { useMemo } from 'react';
import type { DiffSlotProps } from '../lib/types';
import type { PtCanvasSceneV1 } from './types';
import { Badge, Card, EmptyState } from '../components/ui/index';

interface DiffItem {
  id: string;
  type: string;
  label: string;
  status: 'added' | 'removed' | 'changed';
}

function parseElements(json: string): Array<{ id: string; type: string; text?: string; name?: string; versionNonce?: number; x?: number; y?: number; width?: number; height?: number }> {
  try {
    const parsed = JSON.parse(json) as Partial<PtCanvasSceneV1>;
    return (parsed.elements ?? []) as Array<{ id: string; type: string; text?: string; name?: string; versionNonce?: number; x?: number; y?: number; width?: number; height?: number }>;
  } catch {
    return [];
  }
}

export default function CanvasDiffView({ from, to, toLabel }: DiffSlotProps & { toLabel?: string }) {
  const diff = useMemo(() => {
    const aEls = parseElements(from.content);
    const bEls = parseElements(to.content);
    const aMap = new Map(aEls.map((e) => [e.id, e]));
    const bMap = new Map(bEls.map((e) => [e.id, e]));
    const list: DiffItem[] = [];

    for (const [id, bEl] of bMap) {
      const aEl = aMap.get(id);
      const label = bEl.text?.slice(0, 40) || bEl.name || `${bEl.type} (${Math.round(bEl.x ?? 0)}, ${Math.round(bEl.y ?? 0)})`;
      if (!aEl) {
        list.push({ id, type: bEl.type, label, status: 'added' });
      } else if (
        aEl.versionNonce !== bEl.versionNonce ||
        aEl.text !== bEl.text ||
        aEl.x !== bEl.x ||
        aEl.y !== bEl.y ||
        aEl.width !== bEl.width ||
        aEl.height !== bEl.height
      ) {
        list.push({ id, type: bEl.type, label, status: 'changed' });
      }
    }
    for (const [id, aEl] of aMap) {
      if (!bMap.has(id)) {
        const label = aEl.text?.slice(0, 40) || aEl.name || `${aEl.type} (${Math.round(aEl.x ?? 0)}, ${Math.round(aEl.y ?? 0)})`;
        list.push({ id, type: aEl.type, label, status: 'removed' });
      }
    }
    return {
      list,
      added: list.filter((x) => x.status === 'added').length,
      removed: list.filter((x) => x.status === 'removed').length,
      changed: list.filter((x) => x.status === 'changed').length,
      fromCount: aEls.length,
      toCount: bEls.length,
    };
  }, [from.content, to.content]);

  return (
    <Card>
      <div className="page-head">
        <h3>캔버스 요소 비교 (r{from.rev_no} → {toLabel ?? `r${to.rev_no}`})</h3>
        <div className="row gap">
          <Badge tone="ok">추가 +{diff.added}</Badge>
          <Badge tone="warn">변경 ~{diff.changed}</Badge>
          <Badge tone="danger">삭제 -{diff.removed}</Badge>
          <span className="muted small">요소 수 {diff.fromCount} → {diff.toCount}</span>
        </div>
      </div>
      {diff.list.length === 0 ? (
        <EmptyState>변경된 캔버스 요소가 없습니다.</EmptyState>
      ) : (
        <table className="table">
          <thead><tr><th>구분</th><th>유형</th><th>요약</th><th>ID</th></tr></thead>
          <tbody>
            {diff.list.map((item) => (
              <tr key={`${item.status}-${item.id}`}>
                <td>
                  <span className={`b-diff-${item.status}`}>
                    {item.status === 'added' ? '추가' : item.status === 'removed' ? '삭제' : '변경'}
                  </span>
                </td>
                <td>{item.type}</td>
                <td>{item.label}</td>
                <td className="muted small">{item.id.slice(0, 12)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
