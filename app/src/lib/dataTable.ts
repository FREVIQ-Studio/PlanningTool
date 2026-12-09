// UE5 DataTable 검증·내보내기 (v0.4.0)
// 확정본의 마크다운 표를 DataTable로 본다. 첫 열은 행 이름(Name)이다.
// 열 머리 문법: `Damage*:int[0..999]` → 이름 Damage, 필수(*), 정수, 0~999. 형식: string(기본)·int·float·bool.
import type { MdTable } from './tables';

export type ColumnType = 'string' | 'int' | 'float' | 'bool';
export interface ColumnSpec { raw: string; name: string; type: ColumnType; required: boolean; min: number | null; max: number | null }
export interface TableIssue { level: 'error' | 'warn'; row: number | null; column: string | null; message: string }
export interface DataTableResult { name: string; columns: ColumnSpec[]; rows: string[][]; issues: TableIssue[] }

const HEAD_RE = /^(.+?)(\*)?(?::\s*(string|int|integer|float|number|bool|boolean)\s*(?:\[\s*(-?\d+(?:\.\d+)?)?\s*\.\.\s*(-?\d+(?:\.\d+)?)?\s*\])?)?$/i;
const TYPE: Record<string, ColumnType> = { string: 'string', int: 'int', integer: 'int', float: 'float', number: 'float', bool: 'bool', boolean: 'bool' };
const ROW_NAME_RE = /^[A-Za-z0-9_]+$/;
const COL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseColumn(raw: string): ColumnSpec {
  const m = HEAD_RE.exec(raw.trim());
  if (!m) return { raw, name: raw.trim(), type: 'string', required: false, min: null, max: null };
  return {
    raw, name: m[1].trim(), required: !!m[2], type: m[3] ? TYPE[m[3].toLowerCase()] : 'string',
    min: m[4] !== undefined ? Number(m[4]) : null, max: m[5] !== undefined ? Number(m[5]) : null,
  };
}

const INT_RE = /^[-+]?\d+$/;
const FLOAT_RE = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const BOOL_RE = /^(true|false|1|0)$/i;

export function validateDataTable(t: MdTable): DataTableResult {
  const issues: TableIssue[] = [];
  const columns = t.header.map(parseColumn);
  const err = (row: number | null, column: string | null, message: string) => issues.push({ level: 'error', row, column, message });
  const warn = (row: number | null, column: string | null, message: string) => issues.push({ level: 'warn', row, column, message });

  if (!columns.length || columns[0].name.toLowerCase() !== 'name') err(null, columns[0]?.name ?? null, '첫 열 이름은 Name이어야 합니다 (행 이름).');
  const seen = new Map<string, number>();
  columns.forEach((c, k) => {
    if (k > 0 && !COL_NAME_RE.test(c.name)) warn(null, c.name, `열 이름 "${c.name}"은 영문·숫자·_만 쓰는 것이 안전합니다 (구조체 필드명과 맞춰야 함).`);
    const key = c.name.toLowerCase();
    if (seen.has(key)) err(null, c.name, `열 이름 "${c.name}"이 겹칩니다.`);
    seen.set(key, k);
    if (c.min !== null && c.max !== null && c.min > c.max) err(null, c.name, `범위가 잘못됐습니다 (${c.min} > ${c.max}).`);
  });

  const keys = new Map<string, number>();
  t.rows.forEach((cells, r) => {
    const row = r + 1;
    if (cells.length !== columns.length) warn(row, null, `칸 수가 머리(${columns.length})와 다릅니다 (${cells.length}).`);
    const key = (cells[0] ?? '').trim();
    if (!key) err(row, 'Name', '행 이름(Name)이 비었습니다.');
    else {
      if (!ROW_NAME_RE.test(key)) warn(row, 'Name', `행 이름 "${key}"은 영문·숫자·_만 쓰는 것이 안전합니다.`);
      const prev = keys.get(key.toLowerCase());
      if (prev) err(row, 'Name', `행 이름 "${key}"이 ${prev}행과 겹칩니다 (UE는 대소문자를 구분하지 않음).`);
      else keys.set(key.toLowerCase(), row);
    }
    columns.forEach((c, k) => {
      if (k === 0) return;
      const v = (cells[k] ?? '').trim();
      if (!v) { if (c.required) err(row, c.name, '필수 값이 비었습니다.'); return; }
      if (c.type === 'int' && !INT_RE.test(v)) { err(row, c.name, `정수가 아닙니다: "${v}"`); return; }
      if (c.type === 'float' && !FLOAT_RE.test(v)) { err(row, c.name, `숫자가 아닙니다: "${v}"`); return; }
      if (c.type === 'bool' && !BOOL_RE.test(v)) { err(row, c.name, `true/false가 아닙니다: "${v}"`); return; }
      if ((c.type === 'int' || c.type === 'float') && (c.min !== null || c.max !== null)) {
        const n = Number(v);
        if ((c.min !== null && n < c.min) || (c.max !== null && n > c.max)) err(row, c.name, `범위(${c.min ?? ''}..${c.max ?? ''}) 밖입니다: ${v}`);
      }
    });
  });
  if (!t.rows.length) warn(null, null, '행이 없습니다.');
  return { name: t.name, columns, rows: t.rows, issues };
}

const typed = (c: ColumnSpec, v: string): string | number | boolean => {
  const s = v.trim();
  if (c.type === 'int' && INT_RE.test(s)) return parseInt(s, 10);
  if (c.type === 'float' && FLOAT_RE.test(s)) return Number(s);
  if (c.type === 'bool' && BOOL_RE.test(s)) return /^(true|1)$/i.test(s);
  return v;
};

// UE DataTable JSON 가져오기 형식: 객체 배열, 각 객체에 "Name"과 열 값.
export function toDataTableJson(t: DataTableResult): string {
  const rows = t.rows.map((cells) => {
    const o: Record<string, string | number | boolean> = { Name: (cells[0] ?? '').trim() };
    t.columns.forEach((c, k) => { if (k > 0) o[c.name] = (cells[k] ?? '').trim() === '' && c.type !== 'string' ? (c.type === 'bool' ? false : 0) : typed(c, cells[k] ?? ''); });
    return o;
  });
  return JSON.stringify(rows, null, 2) + '\n';
}

// UE CSV 가져오기 형식: 첫 열이 행 이름. 엑셀 수식 방지 접두어(')는 붙이지 않는다 (UE가 값으로 읽음).
const ueCell = (s: string) => /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
export function toDataTableCsv(t: DataTableResult): string {
  const head = ['Name', ...t.columns.slice(1).map((c) => c.name)];
  return [head, ...t.rows.map((cells) => t.columns.map((_, k) => (cells[k] ?? '').trim()))].map((r) => r.map(ueCell).join(',')).join('\r\n') + '\r\n';
}

// 파일 이름에 원본 확정 버전을 넣는다: DT_Skills_DOC-3_v2.json (저장 시 @는 쓸 수 없음)
export function dataTableFileName(tableName: string, docId: number, versionNo: number, ext: 'json' | 'csv') {
  const base = tableName.replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '') || 'Table';
  return `DT_${base}_DOC-${docId}_v${versionNo}.${ext}`;
}
