// 표·마크다운 출력(사람용). 기본은 JSON 봉투.
import type { Envelope } from './envelope';

function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v).replace(/\r?\n/g, ' ');
}

function trunc(s: string, n: number) { return [...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s; }

function rowsOf(data: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(data) && data.every((r) => r && typeof r === 'object' && !Array.isArray(r))) return data as Record<string, unknown>[];
  return null;
}

export function renderTable(e: Envelope, md: boolean): string {
  if (!e.ok) {
    const err = e.error as { code: string; message: string; next?: Array<{ cli: string }> };
    return `오류 ${err.code}: ${err.message}${err.next?.length ? `\n다음: ${err.next.map((n) => n.cli).join('\n      ')}` : ''}\n`;
  }
  const rows: Record<string, unknown>[] = rowsOf(e.data) ?? (e.data && typeof e.data === 'object' && !Array.isArray(e.data)
    ? Object.entries(e.data as Record<string, unknown>).map(([key, value]) => ({ key, value }))
    : [{ value: e.data }]);
  if (!rows.length) return '(결과 없음)\n';
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].slice(0, 12);
  const body = rows.map((r) => cols.map((c) => trunc(cell(r[c]), md ? 200 : 40)));
  let out: string;
  if (md) {
    const esc = (s: string) => s.replace(/\|/g, '\\|');
    out = `| ${cols.join(' | ')} |\n| ${cols.map(() => '---').join(' | ')} |\n` + body.map((b) => `| ${b.map(esc).join(' | ')} |`).join('\n') + '\n';
  } else {
    const w = cols.map((c, i) => Math.max(c.length, ...body.map((b) => b[i].length)));
    out = cols.map((c, i) => c.padEnd(w[i])).join('  ') + '\n' + body.map((b) => b.map((x, i) => x.padEnd(w[i])).join('  ')).join('\n') + '\n';
  }
  if (e.page?.next_cursor) out += `\n다음 페이지: --cursor ${e.page.next_cursor}\n`;
  if (e.warnings?.length) out += e.warnings.map((w) => `경고: ${w}`).join('\n') + '\n';
  return out;
}
