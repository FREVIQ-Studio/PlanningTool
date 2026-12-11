// 메시지 본문 서식 (설계 9.1). 0.5.5 댓글 서식(v055 richText)을 넓혀 쓴다. HTML을 넣지 않고 React 노드로 그린다.
// 더한 것: 코드 블록(```), @[채널](channel)·@[여기](here), #[이름](c:12), 공유 코드(DOC-12@v3 등), planningtool://open/<코드>.
// 링크: https는 기본 브라우저로, planningtool://은 open/<코드>이고 공유 코드일 때만 앱 안에서 이동한다. 그 밖의 planningtool://는 글자로 둔다.
import type { MouseEvent, ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { parse as parseInline, type Token as InlineToken } from '../v055/richText';
import { openExternal } from '../lib/native';
import { parseShareCode, SHARE_CODE_RE, shareCode, targetPath } from '../lib/shareCode';

export type ChatToken =
  | InlineToken
  | { t: 'pre'; v: string }
  | { t: 'broadcast'; v: '채널' | '여기' }
  | { t: 'chanref'; name: string; id: number }
  | { t: 'share'; code: string; path: string };

// 본문 안 특수 조각: 공유 코드 링크, 채널 전체·여기 멘션, 채널 참조, 공유 코드
const CHAT_RE = new RegExp(
  [
    String.raw`planningtool:\/\/open\/([^\s<>()]+)`,
    String.raw`@\[(채널)\]\(channel\)`,
    String.raw`@\[(여기)\]\(here\)`,
    String.raw`#\[([^\]\r\n]{1,80})\]\(c:([1-9]\d{0,15})\)`,
    SHARE_CODE_RE.source,
  ].join('|'),
  'gi',
);

function splitText(v: string): ChatToken[] {
  const out: ChatToken[] = [];
  let last = 0;
  for (const m of v.matchAll(CHAT_RE)) {
    let tok: ChatToken | null = null;
    if (m[1] !== undefined) {
      let code = m[1];
      try { code = decodeURIComponent(code).replace(/[/.,;:!?]+$/, ''); } catch { code = ''; }
      const target = code ? parseShareCode(code) : null;
      if (target) tok = { t: 'share', code: shareCode(target), path: targetPath(target) };
    } else if (m[2] || m[3]) {
      tok = { t: 'broadcast', v: (m[2] || m[3]) as '채널' | '여기' };
    } else if (m[4] !== undefined) {
      tok = { t: 'chanref', name: m[4], id: Number(m[5]) };
    } else if (m[6] !== undefined) {
      const target = parseShareCode(m[6]);
      if (target) tok = { t: 'share', code: m[6], path: targetPath(target) };
    }
    if (!tok) continue;
    if (m.index! > last) out.push({ t: 'text', v: v.slice(last, m.index) });
    out.push(tok);
    last = m.index! + m[0].length;
  }
  if (last < v.length) out.push({ t: 'text', v: v.slice(last) });
  return out;
}

function expand(tokens: InlineToken[]): ChatToken[] {
  return tokens.flatMap((tok): ChatToken[] => {
    if (tok.t === 'text') return splitText(tok.v);
    if (tok.t === 'bold' || tok.t === 'italic' || tok.t === 'strike') return [{ ...tok, c: expand(tok.c) as InlineToken[] }];
    return [tok];
  });
}

/** 본문을 조각으로 나눈다. 코드 블록 안은 서식을 풀지 않는다 */
export function parseChat(body: string): ChatToken[] {
  const out: ChatToken[] = [];
  const parts = body.split(/```/);
  // 짝이 맞지 않으면 마지막 ```는 글자 그대로 둔다
  const closed = parts.length % 2 === 1;
  parts.forEach((part, i) => {
    const inCode = i % 2 === 1 && (closed || i < parts.length - 1);
    if (inCode) out.push({ t: 'pre', v: part.replace(/^[a-z0-9_+-]*\n/i, '').replace(/\n$/, '') });
    else {
      const text = i % 2 === 1 ? '```' + part : part;
      if (text) out.push(...expand(parseInline(text)));
    }
  });
  return out;
}

function Render({ tokens, k, go }: { tokens: ChatToken[]; k: string; go: (path: string) => void }): ReactNode {
  return tokens.map((tok, n) => {
    const key = `${k}${n}`;
    switch (tok.t) {
      case 'text': return tok.v;
      case 'code': return <code key={key} className="v055-code">{tok.v}</code>;
      case 'pre': return <pre key={key} className="chat-pre"><code>{tok.v}</code></pre>;
      case 'bold': return <strong key={key}><Render tokens={tok.c} k={`${key}.`} go={go} /></strong>;
      case 'italic': return <em key={key}><Render tokens={tok.c} k={`${key}.`} go={go} /></em>;
      case 'strike': return <s key={key}><Render tokens={tok.c} k={`${key}.`} go={go} /></s>;
      case 'mention': return <span key={key} className="v3-mention" data-user-id={tok.id}>@{tok.name}</span>;
      case 'broadcast': return <span key={key} className="v3-mention chat-broadcast">@{tok.v}</span>;
      case 'chanref': return <a key={key} href={`#/chat/c/${tok.id}`} className="chat-chanref"
        onClick={(e: MouseEvent) => { e.preventDefault(); go(`/chat/c/${tok.id}`); }}>#{tok.name}</a>;
      case 'share': return <a key={key} href={`#${tok.path}`} className="chat-share-code" title="Folio에서 열기"
        onClick={(e: MouseEvent) => { e.preventDefault(); go(tok.path); }}>{tok.code}</a>;
      case 'att': return <span key={key} className="v055-att">{tok.v}</span>;
      case 'link': return <a key={key} href={tok.href} className="v055-link" title={tok.href}
        onClick={(e: MouseEvent) => { e.preventDefault(); void openExternal(tok.href); }}><Render tokens={tok.c as ChatToken[]} k={`${key}.`} go={go} /></a>;
      default: return null;
    }
  });
}

export function ChatText({ body }: { body: string }) {
  const nav = useNavigate();
  return <span className="chat-text"><Render tokens={parseChat(body)} k="" go={(p) => nav(p)} /></span>;
}
