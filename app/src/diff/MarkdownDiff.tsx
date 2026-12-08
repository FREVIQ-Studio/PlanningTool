import { diffLines } from 'diff';
import type { DiffSlotProps } from '../lib/types';

export function MarkdownDiff({ from, to }: DiffSlotProps) {
  const label = (rev: DiffSlotProps['from']) => 'r' + rev.rev_no + (rev.version_no ? ' (v' + rev.version_no + ')' : '');
  return <DiffView a={from.content} b={to.content} aLabel={label(from)} bLabel={label(to)} />;
}

export function DiffView({ a, b, aLabel, bLabel }: { a: string; b: string; aLabel: string; bLabel: string }) {
  const parts = diffLines(a, b);
  const changed = parts.some((p) => p.added || p.removed);
  return (
    <div className="diff">
      <div className="diff-legend"><span className="del">− {aLabel}</span><span className="add">+ {bLabel}</span></div>
      {!changed && <div className="muted">본문 차이가 없습니다.</div>}
      <pre>{parts.map((p, k) => (
        <span key={k} className={p.added ? 'add' : p.removed ? 'del' : 'same'}>
          {p.value.split('\n').map((line, j, arr) => (j === arr.length - 1 && line === '' ? null : <span key={j} className="dl">{p.added ? '+ ' : p.removed ? '− ' : '  '}{line}{'\n'}</span>))}
        </span>
      ))}</pre>
    </div>
  );
}
