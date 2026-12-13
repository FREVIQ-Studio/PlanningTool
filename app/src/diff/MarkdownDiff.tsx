import { useMemo, useState } from 'react';
import { diffLines } from 'diff';
import type { DiffSlotProps } from '../lib/types';
import { diffTables, parseMarkdownTables } from '../lib/tables';
import { readable } from '../scenario/model';
import { Badge, Card, DataTable, EmptyState, Segmented } from '../components/ui/index';
import '../styles/laneA/collaboration.css';

export function MarkdownDiff({ from, to }: DiffSlotProps) {
  const label = (rev: DiffSlotProps['from']) => 'r' + rev.rev_no + (rev.version_no ? ' (v' + rev.version_no + ')' : '');
  const [mode, setMode] = useState<'text' | 'tables'>('text');
  const tables = useMemo(() => diffTables(parseMarkdownTables(from.content), parseMarkdownTables(to.content)),
    [from.content, to.content]);
  return <div className="a-stack">
    <Segmented label="비교 보기" options={[{ value: 'text', label: '본문' }, { value: 'tables', label: '표' }]} value={mode} onChange={setMode} />
    {mode === 'text' ? <DiffView a={from.content} b={to.content} aLabel={label(from)} bLabel={label(to)} /> :
      tables.length === 0 ? <EmptyState>비교할 표가 없습니다.</EmptyState> : tables.map((table) => <Card key={table.name}>
        <h2>{table.name} <Badge tone={table.status === 'removed' ? 'danger' : table.status === 'changed' ? 'warn' : 'neutral'}>
          {{ changed: '변경', added: '추가', removed: '삭제', same: '같음' }[table.status]}
        </Badge></h2>
        {table.duplicateKeys.length > 0 && <p className="a-draft-notice">첫 열이 중복된 행은 순서대로 비교합니다. {table.duplicateKeys.join(', ')}</p>}
        <DataTable columns={table.header} caption={`${label(from)} → ${label(to)}`}>
          {table.rows.map((row) => <tr key={row.key}>{row.cells.map((cell, index) => <td key={index} className={cell.changed ? 'a-table-change' : ''}>
            {cell.changed && cell.before !== null && <del>{cell.before}</del>}
            {cell.changed && cell.after !== null ? <ins>{cell.after}</ins> : !cell.changed && cell.before}
          </td>)}</tr>)}
        </DataTable>
      </Card>)}
  </div>;
}

export function DiffView({ a, b, aLabel, bLabel }: { a: string; b: string; aLabel: string; bLabel: string }) {
  // 시나리오 원고는 뒤에 붙는 구조 정보(주석)를 빼고 글만 견준다
  const parts = diffLines(readable(a), readable(b));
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
