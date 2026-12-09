// 열람 확인 명단 (v0.4.0): 직군별로 누가 확인했고 누가 아직인지 보여 준다.
import { DISCIPLINE, fmtDateTime } from '../lib/format';
import { useAckRoster, type AckRosterRow } from '../lib/queries/v040';
import type { Discipline } from '../lib/types';

export function groupRoster(rows: AckRosterRow[]) {
  const groups = new Map<string, { done: AckRosterRow[]; waiting: AckRosterRow[] }>();
  for (const r of rows) {
    const key = r.discipline ?? '';
    const g = groups.get(key) ?? { done: [], waiting: [] };
    (r.acked_at ? g.done : g.waiting).push(r);
    groups.set(key, g);
  }
  return [...groups.entries()].map(([discipline, g]) => ({ discipline, label: DISCIPLINE[discipline as Discipline] ?? '직군 미지정', ...g }));
}

export function AckRoster({ itemId, revisionId }: { itemId: number | null; revisionId: number }) {
  const roster = useAckRoster(itemId, revisionId);
  if (!roster.data?.length) return null;
  return <details className="v040-roster">
    <summary>직군별 명단</summary>
    <ul>{groupRoster(roster.data).map((g) => <li key={g.discipline}>
      <strong>{g.label}</strong> <span className="muted">{g.done.length}/{g.done.length + g.waiting.length}</span>
      <div className="v040-roster-names">
        {g.done.map((r) => <span key={r.user_id} className="v040-roster-done" title={fmtDateTime(r.acked_at!)}>✓ {r.display_name}</span>)}
        {g.waiting.map((r) => <span key={r.user_id} className="v040-roster-wait">{r.display_name}</span>)}
      </div>
    </li>)}</ul>
  </details>;
}
