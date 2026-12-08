// 마크다운 렌더링 순서 (DESIGN 14.3): att: 참조 → data-att-id → DOMPurify → DOM 대입
import { Marked } from 'marked';
import DOMPurify from 'dompurify';

const ATT = /^att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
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
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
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
