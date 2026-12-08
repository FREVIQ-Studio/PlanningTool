// 수치 표 (DESIGN 21.5): 엑셀·구글 시트 붙여넣기 → 마크다운 표, CSV 내보내기, 표 단위 비교.
// 표는 기획서 본문(마크다운)에 그대로 들어가므로 리비전과 함께 고정된다. 별도 테이블을 만들지 않는다.

export const TABLE_MAX_ROWS = 500;
export const TABLE_MAX_COLS = 40;
export const CELL_MAX = 500;

// 클립보드 글자가 표(탭 구분, 2행 이상 또는 2열 이상)인지
export function looksLikeSheet(text: string): boolean {
  if (!text.includes('\t')) return false;
  const rows = parseTsv(text);
  return rows.length >= 2 && rows[0].length >= 2 && rows.every((r) => r.length === rows[0].length);
}

// 시트 붙여넣기 형식(TSV, 큰따옴표 안 줄바꿈 포함)을 행 배열로
export function parseTsv(text: string): string[][] {
  const src = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

function mdCell(s: string): string {
  return s.trim().slice(0, CELL_MAX).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

// 행 배열 → 마크다운 표. 첫 행을 머리글로. 숫자만 있는 열은 오른쪽 정렬.
export function rowsToMarkdown(rows: string[][]): { markdown: string; truncated: boolean } {
  if (!rows.length) return { markdown: '', truncated: false };
  const truncated = rows.length > TABLE_MAX_ROWS + 1 || rows.some((r) => r.length > TABLE_MAX_COLS || r.some((cell) => cell.trim().length > CELL_MAX));
  const body = rows.slice(0, TABLE_MAX_ROWS + 1).map((r) => r.slice(0, TABLE_MAX_COLS));
  const cols = Math.max(...body.map((r) => r.length));
  const norm = body.map((r) => [...r, ...Array(cols - r.length).fill('')]);
  const numeric = (c: number) => norm.slice(1).every((r) => r[c].trim() === '' || /^[-+]?[\d,]*\.?\d+%?$/.test(r[c].trim()))
    && norm.slice(1).some((r) => r[c].trim() !== '');
  const head = `| ${norm[0].map((h, i) => mdCell(h) || `열${i + 1}`).join(' | ')} |`;
  const sep = `| ${norm[0].map((_, c) => (numeric(c) ? '---:' : '---')).join(' | ')} |`;
  const lines = norm.slice(1).map((r) => `| ${r.map(mdCell).join(' | ')} |`);
  return { markdown: [head, sep, ...lines].join('\n'), truncated };
}

export function tsvToMarkdown(text: string) {
  return rowsToMarkdown(parseTsv(text));
}

// 엑셀에서 열 때 수식으로 실행되지 않게 =,+,-,@ 로 시작하는 글자 칸 앞에 ' 를 붙인다 (CSV 수식 주입 방지)
function csvCell(s: string): string {
  let v = s;
  if (/^[=+\-@\t\r]/.test(v) && !/^[-+]?\d[\d,]*\.?\d*%?$/.test(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
export function rowsToCsv(rows: string[][]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

export function htmlTableToRows(t: HTMLTableElement): string[][] {
  return [...t.rows].map((r) => [...r.cells].map((c) => (c.textContent ?? '').trim()));
}

// 마크다운 본문에서 표 찾기 (GFM 파이프 표). 바로 위 제목을 표 이름으로 쓴다.
export interface MdTable { name: string; header: string[]; rows: string[][] }

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; }
    else if (s[i] === '|') { out.push(cur.trim()); cur = ''; }
    else cur += s[i];
  }
  out.push(cur.trim());
  return out;
}

export function parseMarkdownTables(md: string): MdTable[] {
  const lines = (md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: MdTable[] = [];
  let heading = '';
  let inCode = false;
  const used = new Map<string, number>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    if (h) { heading = h[1].trim(); continue; }
    if (l.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const header = splitRow(l);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].includes('|') && lines[j].trim() !== '') { rows.push(splitRow(lines[j])); j++; }
      const base = heading || `표`;
      const n = (used.get(base) ?? 0) + 1;
      used.set(base, n);
      out.push({ name: n > 1 ? `${base} (${n})` : base, header, rows });
      i = j - 1;
    }
  }
  return out;
}

// 표 비교: 첫 열을 행 키로 본다. 칸 단위로 바뀐 곳을 알려 준다.
export interface TableDiff {
  name: string;
  status: 'added' | 'removed' | 'changed' | 'same';
  header: string[];
  duplicateKeys: string[];
  rows: { key: string; status: 'added' | 'removed' | 'changed' | 'same'; cells: { before: string | null; after: string | null; changed: boolean }[] }[];
}

function indexedRows(table: MdTable, originalKeys: Set<string>, duplicates: Set<string>) {
  const rows = new Map<string, string[]>();
  const counts = new Map<string, number>();
  for (const row of table.rows) {
    const key = row[0] ?? '';
    let count = (counts.get(key) ?? 0) + 1;
    if (count > 1) duplicates.add(key);
    while (count > 1 && originalKeys.has(`${key}#${count}`)) count++;
    counts.set(key, count);
    rows.set(count === 1 ? key : `${key}#${count}`, row);
  }
  return rows;
}

export function diffTables(a: MdTable[], b: MdTable[]): TableDiff[] {
  const out: TableDiff[] = [];
  const bByName = new Map(b.map((t) => [t.name, t]));
  const aNames = new Set(a.map((t) => t.name));
  for (const ta of a) {
    const tb = bByName.get(ta.name);
    out.push(diffOne(ta, tb ?? { ...ta, rows: [] }, tb ? undefined : 'removed'));
  }
  for (const tb of b) if (!aNames.has(tb.name)) {
    out.push(diffOne({ ...tb, rows: [] }, tb, 'added'));
  }
  return out;
}

function diffOne(a: MdTable, b: MdTable, presence?: 'added' | 'removed'): TableDiff {
  // 열은 이름으로 맞춘다 (열 순서가 바뀌어도 값 비교)
  const header = [...b.header, ...a.header.filter((h) => !b.header.includes(h))];
  const col = (t: MdTable, h: string) => t.header.indexOf(h);
  const originalKeys = new Set([...a.rows, ...b.rows].map((r) => r[0] ?? ''));
  const duplicates = new Set<string>();
  const aRows = indexedRows(a, originalKeys, duplicates);
  const bRows = indexedRows(b, originalKeys, duplicates);
  const keys = [...bRows.keys(), ...[...aRows.keys()].filter((k) => !bRows.has(k))];
  const rows = keys.map((k) => {
    const ra = aRows.get(k);
    const rb = bRows.get(k);
    const cells = header.map((h) => {
      const before = ra && col(a, h) >= 0 ? ra[col(a, h)] ?? '' : null;
      const after = rb && col(b, h) >= 0 ? rb[col(b, h)] ?? '' : null;
      return { before, after, changed: before !== after };
    });
    const status: 'added' | 'removed' | 'changed' | 'same' = !ra ? 'added' : !rb ? 'removed' : cells.some((c) => c.changed) ? 'changed' : 'same';
    return { key: k, status, cells };
  });
  const changed = rows.some((r) => r.status !== 'same') || header.length !== a.header.length || header.length !== b.header.length;
  return { name: b.name, status: presence ?? (changed ? 'changed' : 'same'), header, rows, duplicateKeys: [...duplicates] };
}
