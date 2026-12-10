// v0.5.5 댓글 본문 서식: 컴포저 도구 줄이 넣는 가벼운 표기만 React 노드로 그린다(HTML 대입 없음).
//   **굵게**  _기울임_  ~~취소선~~  `코드`  [글자](https://주소)  https://주소  @[이름](id)
// 코드 안은 서식을 풀지 않는다. 링크는 https만 열고, 첨부 참조([이름](att:id))는 파일 이름만 보인다.
import type { MouseEvent, ReactNode } from 'react';
import { openExternal } from '../lib/native';

export type Token =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'bold' | 'italic' | 'strike'; c: Token[] }
  | { t: 'link'; href: string; c: Token[] }
  | { t: 'att'; v: string }
  | { t: 'mention'; name: string; id: string };

const UUID = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
// 앞에서부터 가장 먼저 맞는 규칙 하나를 쓴다. 순서가 우선순위다(코드 > 멘션 > 링크 > 강조).
const RULES: { re: RegExp; make: (m: RegExpExecArray) => Token }[] = [
  { re: /`([^`\n]+)`/y, make: (m) => ({ t: 'code', v: m[1] }) },
  { re: new RegExp(`@\\[([^\\]\\r\\n]{1,200})\\]\\((${UUID})\\)`, 'iy'), make: (m) => ({ t: 'mention', name: m[1], id: m[2] }) },
  { re: /\[([^\]\n]{1,300})\]\(att:([0-9a-f-]{36})\)/iy, make: (m) => ({ t: 'att', v: m[1] }) },
  { re: /\[([^\]\n]{1,300})\]\((https:\/\/[^\s)]+)\)/iy, make: (m) => ({ t: 'link', href: m[2], c: parse(m[1]) }) },
  { re: /https:\/\/[^\s<>()]+[^\s<>().,;:!?'"”’)]/iy, make: (m) => ({ t: 'link', href: m[0], c: [{ t: 'text', v: m[0] }] }) },
  { re: /\*\*(?=\S)([^\n]*?\S)\*\*/y, make: (m) => ({ t: 'bold', c: parse(m[1]) }) },
  { re: /~~(?=\S)([^\n]*?\S)~~/y, make: (m) => ({ t: 'strike', c: parse(m[1]) }) },
  { re: /_(?=\S)([^\n_]*?\S)_(?![A-Za-z0-9_])/y, make: (m) => ({ t: 'italic', c: parse(m[1]) }) },
];
// 기울임 "_"는 낱말 안(snake_case)에서는 시작하지 않는다
const startsWord = (text: string, i: number) => i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1]);

export function parse(text: string): Token[] {
  const out: Token[] = [];
  let buf = '';
  let i = 0;
  while (i < text.length) {
    let hit: Token | null = null;
    let len = 0;
    const ch = text[i];
    if ('`@[h*~_'.includes(ch) || ch === 'H') {
      for (const rule of RULES) {
        if (rule.re.source.startsWith('_') && !startsWord(text, i)) continue;
        rule.re.lastIndex = i;
        const m = rule.re.exec(text);
        if (m) { hit = rule.make(m); len = m[0].length; break; }
      }
    }
    if (hit) {
      if (buf) { out.push({ t: 'text', v: buf }); buf = ''; }
      out.push(hit);
      i += len;
    } else {
      buf += ch;
      i += 1;
    }
  }
  if (buf) out.push({ t: 'text', v: buf });
  return out;
}

function render(tokens: Token[], key = ''): ReactNode[] {
  return tokens.map((tok, n) => {
    const k = `${key}${n}`;
    switch (tok.t) {
      case 'text': return tok.v;
      case 'code': return <code key={k} className="v055-code">{tok.v}</code>;
      case 'bold': return <strong key={k}>{render(tok.c, `${k}.`)}</strong>;
      case 'italic': return <em key={k}>{render(tok.c, `${k}.`)}</em>;
      case 'strike': return <s key={k}>{render(tok.c, `${k}.`)}</s>;
      case 'mention': return <span key={k} className="v3-mention" data-user-id={tok.id}>@{tok.name}</span>;
      case 'att': return <span key={k} className="v055-att">{tok.v}</span>;
      case 'link': return <a key={k} href={tok.href} className="v055-link" title={tok.href}
        onClick={(e: MouseEvent) => { e.preventDefault(); void openExternal(tok.href); }}>{render(tok.c, `${k}.`)}</a>;
      default: return null;
    }
  });
}

export function RichText({ body }: { body: string }) {
  return <>{render(parse(body))}</>;
}
