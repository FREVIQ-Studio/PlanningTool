// 타임라인(간트) 보기 (v0.4.0): 빌드 기간·일정은 막대, 기획서·이슈 마감은 점으로 한 줄씩 놓는다.
import { dayRange, timelineRows } from '../lib/schedule';
import type { CalendarEntry, CalendarKind } from '../lib/types';
import { EmptyState } from '../components/ui/index';

const KIND: Record<CalendarKind, string> = { event: '일정', doc_due: '기획서', build: '빌드', issue_due: '이슈' };

export function Timeline({ entries, from, to, today, onOpen }: { entries: CalendarEntry[]; from: string; to: string; today: string; onOpen: (e: CalendarEntry) => void }) {
  const days = dayRange(from, to);
  const rows = timelineRows(entries, from, to);
  if (!rows.length) return <EmptyState>이 기간에 표시할 일정이 없습니다.</EmptyState>;
  const cols = `minmax(140px, 220px) repeat(${days.length}, minmax(22px, 1fr))`;
  const todayCol = days.indexOf(today);
  return <div className="v040-timeline" role="table" aria-label="타임라인">
    <div className="v040-tl-row v040-tl-head" role="row" style={{ gridTemplateColumns: cols }}>
      <span role="columnheader">항목</span>
      {days.map((d, i) => <span key={d} role="columnheader" className={i === todayCol ? 'v040-tl-today' : ''} title={d}>{Number(d.slice(8))}</span>)}
    </div>
    {rows.map((r) => <div key={r.key} className="v040-tl-row" role="row" style={{ gridTemplateColumns: cols }}>
      <span role="rowheader" className="v040-tl-label" title={r.label}><small className="muted">{KIND[r.kind]}</small> {r.label}</span>
      <button type="button" role="cell" onClick={() => onOpen(r.entry)}
        className={`v040-tl-bar v3-kind-${r.kind}${r.entry.kind === 'event' ? ` v3-color-${r.entry.color ?? 'teal'}` : ''}${r.span === 1 && r.kind !== 'build' ? ' v040-tl-point' : ''}${r.blocked ? ' v040-blocked' : ''}`}
        style={{ gridColumn: `${r.startCol + 2} / span ${r.span}` }}
        title={`${r.label}${r.entry.assignee_name ? ` · ${r.entry.assignee_name}` : ''}${r.blocked ? ' · 선행 이슈 미완료' : ''}`}>
        {r.span > 2 ? r.label : ''}
      </button>
    </div>)}
  </div>;
}
