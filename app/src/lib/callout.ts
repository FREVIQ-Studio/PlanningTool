// 콜아웃: GitHub과 같은 표준 마크다운(> [!NOTE])을 쓴다. 콜아웃을 모르는 앱·도구에서는 인용문으로 보인다.
// 화면 렌더러(lib/markdown.ts)와 블록 편집기(editor/docBlocks.ts)가 같은 규칙을 쓰도록 marked 토큰을 여기서 해석한다.

export const CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];
export const CALLOUT_LABEL: Record<CalloutKind, string> = { note: '참고', tip: '팁', important: '중요', warning: '주의', caution: '경고' };

// 0.8.0 이하의 블록 편집기는 저장할 때 대괄호를 \[!NOTE\]로 바꾼다. 그 모양도 콜아웃으로 읽는다.
const MARK = /^\\?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\\?\][ \t]*(?:\n|$)/i;

export const isCalloutKind = (v: unknown): v is CalloutKind => CALLOUT_KINDS.includes(v as CalloutKind);

interface Tok { type: string; raw?: string; text?: string; tokens?: Tok[] }

/** 인용문 토큰이 콜아웃이면 종류와 표시 줄을 뺀 안쪽 토큰을 준다. 원래 토큰은 바꾸지 않는다. */
export function readCallout<T>(tokens: T[] | undefined): { kind: CalloutKind; tokens: T[] } | null {
  const all = (tokens ?? []) as unknown as Tok[];
  const first = all[0];
  if (first?.type !== 'paragraph') return null;
  const raw = first.raw ?? '';
  const m = MARK.exec(raw);
  if (!m) return null;
  const kind = m[1].toLowerCase() as CalloutKind;
  const inline = first.tokens ?? [];
  const br = inline.findIndex((t) => t.type === 'br');
  const body = raw.slice(m[0].length);
  if (br < 0 && body.trim()) return null;
  const rest = br < 0 ? [] : inline.slice(br + 1);
  const head = rest.length ? [{ ...first, raw: body, text: body, tokens: rest }] : [];
  const tail = all.slice(1);
  if (!head.length) while (tail[0]?.type === 'space') tail.shift();
  return { kind, tokens: [...head, ...tail] as unknown as T[] };
}

/** 저장 형식의 표시 줄 */
export const calloutMark = (kind: CalloutKind) => `[!${kind.toUpperCase()}]`;
