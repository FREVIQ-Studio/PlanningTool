// UE5 DataTable 검증·내보내기 (v0.4.0): 확정본의 표를 검사하고 JSON/CSV로 저장한다.
import { useMemo, useState } from 'react';
import { Download, Table2 } from 'lucide-react';
import { dataTableFileName, toDataTableCsv, toDataTableJson, validateDataTable, type DataTableResult } from '../lib/dataTable';
import { saveExport } from '../lib/native';
import { parseMarkdownTables } from '../lib/tables';
import type { DocumentRow, Revision } from '../lib/types';
import { useAsk, useToast } from '../components/ui';
import { Badge, Button, Card } from '../components/ui/index';

export function DataTablePanel({ doc, revision }: { doc: Pick<DocumentRow, 'id'>; revision: Pick<Revision, 'content' | 'version_no'> }) {
  const toast = useToast();
  const ask = useAsk();
  const tables = useMemo(() => parseMarkdownTables(revision.content ?? '').map(validateDataTable), [revision.content]);
  const [openName, setOpenName] = useState<string | null>(null);
  if (!tables.length || revision.version_no === null) return null;
  const v = revision.version_no;

  const save = async (t: DataTableResult, ext: 'json' | 'csv') => {
    const errors = t.issues.filter((i) => i.level === 'error').length;
    if (errors && !await ask({ title: `${t.name} 내보내기`, message: `오류가 ${errors}개 있습니다. UE에서 가져오기가 실패할 수 있습니다. 그래도 내보낼까요?`, confirm: '내보내기' })) return;
    try {
      const name = dataTableFileName(t.name, doc.id, v, ext);
      const p = await saveExport(name, ext === 'json' ? toDataTableJson(t) : toDataTableCsv(t), ext === 'json' ? 'application/json' : 'text/csv');
      toast(p ? `저장했습니다: ${p}` : `${name}을 내려받았습니다.`);
    } catch (e) { toast((e as Error).message, 'err'); }
  };

  return <Card className="v040-datatable">
    <h2><Table2 size={16} /> UE5 DataTable <small className="muted">DOC-{doc.id}@v{v}</small></h2>
    <p className="small muted">첫 열 Name은 행 이름입니다. 열 머리에 <code>Damage*:int[0..999]</code>처럼 쓰면 필수(*)·형식(int·float·bool)·범위를 검사합니다.</p>
    <ul className="v040-dt-list">{tables.map((t) => {
      const errors = t.issues.filter((i) => i.level === 'error');
      const warns = t.issues.filter((i) => i.level === 'warn');
      const shown = openName === t.name;
      return <li key={t.name}>
        <div className="row gap wrap">
          <strong>{t.name}</strong>
          <span className="small muted">{t.rows.length}행 · {t.columns.length}열</span>
          {errors.length ? <Badge tone="danger">오류 {errors.length}</Badge> : <Badge tone="ok">통과</Badge>}
          {warns.length > 0 && <Badge tone="warn">주의 {warns.length}</Badge>}
          {t.issues.length > 0 && <button type="button" className="link small" onClick={() => setOpenName(shown ? null : t.name)}>{shown ? '접기' : '자세히'}</button>}
          <span className="v040-dt-actions">
            <Button onClick={() => void save(t, 'json')}><Download size={14} /> JSON</Button>
            <Button onClick={() => void save(t, 'csv')}><Download size={14} /> CSV</Button>
          </span>
        </div>
        {shown && <ul className="v040-dt-issues">{t.issues.slice(0, 50).map((i, k) => <li key={k} className={`small v040-dt-${i.level}`}>
          {i.row ? `${i.row}행 ` : ''}{i.column ? `[${i.column}] ` : ''}{i.message}
        </li>)}{t.issues.length > 50 && <li className="small muted">외 {t.issues.length - 50}개</li>}</ul>}
      </li>;
    })}</ul>
  </Card>;
}
