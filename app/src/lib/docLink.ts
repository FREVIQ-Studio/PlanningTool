// [[ 로 기획서를 찾아 [제목](DOC-12) 링크를 넣는다. 저장 형식은 예전부터 앱이 읽던 문서 링크라 이전 앱·pt CLI와 역참조가 그대로 읽는다.
import { mentionScore } from '../v3/Mention';

export interface LinkDoc { id: number; title: string; path?: string }

/** 커서 앞의 "[[검색어". 닫는 괄호나 줄바꿈이 있으면 아니다. */
export function docLinkQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /\[\[([^[\]\n]{0,60})$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[0].length, query: m[1] } : null;
}

export function filterLinkDocs(docs: LinkDoc[], query: string, limit = 8): LinkDoc[] {
  const q = query.trim();
  const id = /^(?:DOC-)?(\d+)$/i.exec(q)?.[1];
  const compact = q.replace(/\s+/g, '');
  return docs
    .map((d) => ({ d, score: id && String(d.id) === id ? -1 : mentionScore(d.title.replace(/\s+/g, ''), compact) ?? (id && String(d.id).startsWith(id) ? 4 : null) }))
    .filter((x): x is { d: LinkDoc; score: number } => x.score !== null)
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((x) => x.d);
}

const plainTitle = (title: string) => title.replace(/\s+/g, ' ').trim();
export const docLinkText = (d: LinkDoc) => plainTitle(d.title) || `DOC-${d.id}`;
export function docLinkMarkdown(d: LinkDoc): string {
  return `[${docLinkText(d).replace(/[\\`*_[\]<>~|&]/g, '\\$&')}](DOC-${d.id})`;
}
