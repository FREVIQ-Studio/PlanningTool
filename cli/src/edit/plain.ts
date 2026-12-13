// 마크다운 → 화면에 보이는 글자. 구절 댓글의 위치를 앱과 같은 글자로 만들 때 쓴다(앱은 그린 DOM에서 모은다).
// 빈칸 차이는 textAnchor가 무시하므로 블록 사이는 줄바꿈 하나로 둔다.
import { Lexer, type Token } from 'marked';
import { readCallout } from '../../../app/src/lib/callout';

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const entities = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, k: string) => ENT[k]);

export function plainText(src: string): string {
  const out: string[] = [];
  const walk = (tokens: Token[]) => { for (const t of tokens) one(t); };
  const one = (t: Token) => {
    const g = t as Token & { tokens?: Token[]; text?: string };
    switch (t.type) {
      case 'space': case 'hr': case 'def': case 'image': case 'checkbox': return;
      case 'html': out.push(entities(t.raw.replace(/<!--[\s\S]*?-->|<[^>]*>/g, ''))); return;
      case 'br': out.push('\n'); return;
      case 'code': case 'codespan': out.push(g.text ?? ''); break;
      case 'escape': out.push(g.text ?? ''); return;
      case 'list': for (const item of (t as { items: Token[] }).items) one(item); return;
      case 'table': {
        const tb = t as unknown as { header: Array<{ tokens: Token[] }>; rows: Array<Array<{ tokens: Token[] }>> };
        for (const row of [tb.header, ...tb.rows]) for (const cell of row) { walk(cell.tokens); out.push('\n'); }
        return;
      }
      case 'blockquote': walk(readCallout(g.tokens ?? [])?.tokens ?? g.tokens ?? []); break;
      default: if (g.tokens) walk(g.tokens); else out.push(entities(g.text ?? ''));
    }
    if (['paragraph', 'heading', 'code', 'blockquote', 'list_item'].includes(t.type)) out.push('\n');
  };
  walk(new Lexer({ gfm: true, breaks: true }).lex(src));
  return out.join('');
}
