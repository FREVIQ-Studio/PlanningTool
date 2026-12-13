// 마크다운 렌더링 순서 (DESIGN 14.3): att: 참조 → data-att-id → DOMPurify → DOM 대입
import { Marked, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { CALLOUT_LABEL, readCallout } from './callout';

const ATT = /^att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 본문의 공유 코드(DOC-12, DOC-12@v3, ITEM-45, BUILD-0.0.3)는 앱 안 링크로 만든다 (DESIGN 21.4 문서 간 링크)
export const REF_SOURCE = String.raw`(?:ITEM-[1-9]\d{0,17}(?:(?:@DOC-[1-9]\d{0,17})?@v[1-9]\d{0,8})?|DOC-[1-9]\d{0,17}(?:@v[1-9]\d{0,8})?|ISSUE-[1-9]\d{0,17}|MSG-[1-9]\d{0,14}|BUILD-(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})(?:-[a-z0-9]{1,20})?)`;
const REF_AT = new RegExp(String.raw`^${REF_SOURCE}(?![\w@-])`);
const REF_START = new RegExp(String.raw`(?<![\w@-])(?:DOC|ITEM|BUILD|ISSUE|MSG)-`);

const marked = new Marked({
  gfm: true,
  breaks: true,
  extensions: [{
    name: 'shareRef',
    level: 'inline',
    start(src: string) { const i = src.search(REF_START); return i < 0 ? undefined : i; },
    tokenizer(this: { lexer: { state: { inLink: boolean } } }, src: string, tokens: { raw?: string }[]) {
      if (this.lexer.state.inLink) return undefined;
      // 단어 중간(XDOC-1)은 무시: start()는 앞 글자를 못 보므로 직전 토큰의 끝 글자로 판단한다
      if (/[\w-]$/.test(tokens?.at(-1)?.raw ?? '')) return undefined;
      const m = REF_AT.exec(src);
      if (!m) return undefined;
      return { type: 'shareRef', raw: m[0], code: m[0] };
    },
    renderer(token: Tokens.Generic) {
      if (typeof token.code !== 'string') return '';
      const code = esc(token.code);
      return `<a href="planningtool://open/${code}" class="ref">${code}</a>`;
    },
  }],
  renderer: {
    // > [!NOTE] 콜아웃. 나머지 인용문은 기본 모양 그대로
    blockquote({ tokens }) {
      const c = readCallout(tokens);
      if (!c) return `<blockquote>\n${this.parser.parse(tokens)}</blockquote>\n`;
      return `<blockquote class="pt-callout pt-callout-${c.kind}">\n<p class="pt-callout-title">${CALLOUT_LABEL[c.kind]}</p>\n${this.parser.parse(c.tokens)}</blockquote>\n`;
    },
    image({ href, title, text }) {
      const m = ATT.exec(href ?? '');
      if (m) return `<img data-att-id="${m[1].toLowerCase()}" alt="${esc(text ?? '')}"${title ? ` title="${esc(title)}"` : ''}>`;
      // 외부 이미지는 불러오지 않는다 (추적·CSP). 링크로만 보여 준다.
      return `<a href="${esc(href ?? '')}">${esc(text || href || '이미지')}</a>`;
    },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      const m = ATT.exec(href ?? '');
      if (m) return `<a data-att-id="${m[1].toLowerCase()}" data-att-link="1">${inner}</a>`;
      // [설명](DOC-12) 처럼 코드만 적은 링크도 앱 안 링크로
      if (href && new RegExp(`^${REF_SOURCE}$`).test(href)) return `<a href="planningtool://open/${esc(href)}" class="ref">${inner}</a>`;
      return `<a href="${esc(href ?? '')}"${title ? ` title="${esc(title)}"` : ''}>${inner}</a>`;
    },
  },
});

// data-att-id(첨부 uuid)와 data-att-link만 남기고 나머지 data- 속성은 지운다
DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (data.attrName === 'data-att-id' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(data.attrValue)) {
    data.forceKeepAttr = true;
  } else if (data.attrName === 'data-att-link' && data.attrValue === '1') {
    data.forceKeepAttr = true;
  }
});

export function renderMarkdown(src: string): string {
  const html = marked.parse(src ?? '', { async: false }) as string;
  return DOMPurify.sanitize(html, {
    // https만 외부 브라우저로 연다. planningtool:은 앱 안에서 해석, mailto는 주소 복사. http: 등은 href를 지운다.
    ALLOWED_URI_REGEXP: /^(?:https:|planningtool:\/\/open\/|mailto:|#)/i,
    FORBID_TAGS: ['style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['style'],
    ALLOW_DATA_ATTR: false,
  });
}

export function attachmentRefs(src: string): string[] {
  const out = new Set<string>();
  for (const m of (src ?? '').matchAll(/att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi)) out.add(m[1].toLowerCase());
  return [...out];
}

// 본문이 가리키는 기획서 id (DOC-12, ITEM…@DOC-12…). 서버의 app.doc_refs와 같은 규칙
export function docRefs(src: string): number[] {
  const out = new Set<number>();
  for (const m of (src ?? '').matchAll(/(?<![\w-])DOC-([1-9]\d{0,17})(?![\w-])/g)) out.add(Number(m[1]));
  return [...out];
}
