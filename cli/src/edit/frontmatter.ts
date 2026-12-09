// pull 파일 머리말 (docs/DESIGN-ai-cli.md 7.1): pt_doc, pt_base_rev, pt_kind, pt_title, pt_server, pt_eol
import { usage } from '../core/errors';

export interface Front {
  pt_doc: number;
  pt_base_rev: number;
  pt_kind: 'markdown' | 'canvas';
  pt_title: string;
  pt_server: string;
  pt_eol: 'lf' | 'crlf';
}

export const toLf = (s: string) => s.replace(/\r\n?/g, '\n');
export const eolOf = (s: string): 'lf' | 'crlf' => (/\r\n/.test(s) ? 'crlf' : 'lf');
export const withEol = (s: string, eol: 'lf' | 'crlf') => (eol === 'crlf' ? toLf(s).replace(/\n/g, '\r\n') : toLf(s));

export function compose(f: Front, body: string): string {
  const lines = [
    '---',
    `pt_doc: ${f.pt_doc}`,
    `pt_base_rev: ${f.pt_base_rev}`,
    `pt_kind: ${f.pt_kind}`,
    `pt_title: ${JSON.stringify(f.pt_title)}`,
    `pt_server: ${f.pt_server}`,
    `pt_eol: ${f.pt_eol}`,
    '---',
    '',
  ];
  return lines.join('\n') + toLf(body);
}

// 머리말이 없으면 null. 본문은 LF로 정규화해서 돌려준다.
export function split(text: string): { front: Front | null; body: string } {
  const t = toLf(text.replace(/^﻿/, ''));
  if (!t.startsWith('---\n')) return { front: null, body: t };
  const end = t.indexOf('\n---\n', 3);
  if (end < 0) return { front: null, body: t };
  const head = t.slice(4, end);
  let body = t.slice(end + 5);
  if (body.startsWith('\n')) body = body.slice(1);
  const kv: Record<string, string> = {};
  for (const line of head.split('\n')) {
    const m = /^(pt_[a-z_]+):\s*(.*)$/.exec(line.trim());
    if (m) kv[m[1]] = m[2];
  }
  if (!kv.pt_doc) return { front: null, body: t };
  let title = kv.pt_title ?? '';
  if (title.startsWith('"')) {
    try { title = JSON.parse(title); } catch { throw usage('머리말 pt_title의 따옴표가 맞지 않습니다.'); }
  }
  const front: Front = {
    pt_doc: Number(kv.pt_doc),
    pt_base_rev: Number(kv.pt_base_rev),
    pt_kind: kv.pt_kind === 'canvas' ? 'canvas' : 'markdown',
    pt_title: title,
    pt_server: kv.pt_server ?? '',
    pt_eol: kv.pt_eol === 'crlf' ? 'crlf' : 'lf',
  };
  if (!Number.isSafeInteger(front.pt_doc) || front.pt_doc < 1 || !Number.isSafeInteger(front.pt_base_rev) || front.pt_base_rev < 1) {
    throw usage('머리말의 pt_doc·pt_base_rev가 올바르지 않습니다. pt doc pull로 다시 받으세요.');
  }
  return { front, body };
}

export function hasConflictMarkers(s: string): boolean {
  return /^(<{7}|={7}|>{7}|\|{7})( |$)/m.test(s);
}
