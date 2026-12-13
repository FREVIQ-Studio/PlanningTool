// 블록 편집기의 콜아웃과 접기 블록.
// - 콜아웃은 인용문에 종류(callout)를 붙인 것이다. 저장은 "> [!NOTE]"
// - 접기는 <details><summary>…</summary> … </details> 한 가지 모양만 읽는다. 다른 모양의 HTML은
//   지금까지처럼 마크다운 모드로 연다(markdownBridge.isBlockSafe).
import { Node, mergeAttributes, type JSONContent } from '@tiptap/core';
import Blockquote from '@tiptap/extension-blockquote';
import { TextSelection } from '@tiptap/pm/state';
import { calloutMark, isCalloutKind, readCallout, type CalloutKind } from '../lib/callout';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    docBlocks: {
      setCallout: (kind: CalloutKind) => ReturnType;
      insertDetails: () => ReturnType;
    };
  }
}

const renderQuote = Blockquote.config.renderMarkdown!;

export const CalloutBlockquote = Blockquote.extend({
  addAttributes() {
    return {
      callout: {
        default: null,
        parseHTML: (el: HTMLElement) => /pt-callout-(note|tip|important|warning|caution)/.exec(el.className)?.[1] ?? null,
        renderHTML: (attrs: Record<string, unknown>) => (isCalloutKind(attrs.callout) ? { class: `pt-callout pt-callout-${attrs.callout}` } : {}),
      },
    };
  },
  parseMarkdown: (token, helpers) => {
    const c = readCallout(token.tokens);
    const children = (helpers.parseBlockChildren ?? helpers.parseChildren)(c ? c.tokens : token.tokens ?? []);
    return helpers.createNode('blockquote', c ? { callout: c.kind } : undefined, children.length ? children : [{ type: 'paragraph' }]);
  },
  renderMarkdown(node, h, ctx) {
    const raw = renderQuote.call(this, node, h, ctx);
    const kind = (node as JSONContent).attrs?.callout;
    if (!isCalloutKind(kind)) return raw;
    const quote = raw.replace(/^(?:>[ \t]*\n)+/, '').replace(/(?:\n>[ \t]*)+$/, '');
    const first = (node as JSONContent).content?.[0];
    const mark = `> ${calloutMark(kind)}`;
    if (!quote.replace(/^>\s*$/gm, '').trim()) return mark;
    // 문단이 아닌 블록(목록·표 등)이 먼저 오면 한 줄 띄워야 표시 줄에 붙지 않는다
    return first?.type === 'paragraph' && first.content?.length ? `${mark}\n${quote}` : `${mark}\n>\n${quote}`;
  },
  addCommands() {
    return {
      ...this.parent?.(),
      setCallout: (kind: CalloutKind) => ({ state, commands, chain }) => {
        const { $from } = state.selection;
        for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === this.type) return commands.updateAttributes(this.name, { callout: kind });
        return chain().wrapIn(this.name, { callout: kind }).run();
      },
    };
  },
});

const OPEN = /^<details( open(?:="(?:open)?")?)?>[ \t]*\n?[ \t]*<summary>([^<\n]*)<\/summary>[ \t]*(?=\n|$)/;

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const encode = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 글 맨 앞의 접기 블록을 읽는다. 화면 렌더러(HTML 블록 규칙)와 결과가 같아지는 모양만 받는다. */
export function scanDetails(src: string): { raw: string; open: boolean; summary: string; body: string } | null {
  const m = OPEN.exec(src);
  if (!m) return null;
  const lines = src.slice(m[0].length).split('\n');
  // lines[0]은 여는 줄의 나머지(빈 글자). HTML 블록은 빈 줄에서 끝나므로 그다음 줄은 비어 있어야 한다.
  if (lines.length < 3 || lines[1].trim()) return null;
  let depth = 1;
  let fence: string | null = null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) fence = null;
      continue;
    }
    if (f) { fence = f[1]; continue; }
    if (/^<details[\s>]/.test(line)) depth++;
    else if (/^<\/details>[ \t]*$/.test(line) && --depth === 0) {
      if (lines[i - 1].trim() || lines[i + 1]?.trim()) return null;
      const raw = m[0] + lines.slice(0, i + 1).join('\n') + (i + 1 < lines.length ? '\n' : '');
      return { raw, open: !!m[1], summary: decode(m[2]), body: lines.slice(1, i).join('\n').replace(/^\n+|\n+$/g, '') };
    }
  }
  return null;
}

export const DetailsSummary = Node.create({
  name: 'detailsSummary',
  content: 'text*',
  marks: '',
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'summary' }, { tag: 'div[data-details-summary]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-details-summary': '', class: 'v3-be-details-summary' }), 0],
  renderMarkdown: (node: JSONContent) => encode((node.content ?? []).map((c) => c.text ?? '').join('').replace(/\s+/g, ' ').trim()),
  addKeyboardShortcuts() {
    const inSummary = () => {
      const { $from, empty } = this.editor.state.selection;
      return empty && $from.parent.type === this.type ? $from : null;
    };
    return {
      // 제목에서 Enter: 뒤 글자를 본문 첫 문단으로 내린다
      Enter: () => {
        const $from = inSummary();
        if (!$from) return false;
        const { state, view } = this.editor;
        const next = $from.node($from.depth - 1).child(1);
        if ($from.parentOffset === $from.parent.content.size && next.type.name === 'paragraph' && !next.content.size) {
          return this.editor.commands.setTextSelection($from.after() + 1);
        }
        const rest = $from.parent.content.cut($from.parentOffset);
        const tr = state.tr.delete($from.pos, $from.end());
        const at = tr.mapping.map($from.after());
        tr.insert(at, state.schema.nodes.paragraph.create(null, rest));
        view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
        return true;
      },
      // 제목 맨 앞에서 Backspace: 접기를 풀고 내용은 남긴다
      Backspace: () => {
        const $from = inSummary();
        if (!$from || $from.parentOffset > 0) return false;
        const { state, view } = this.editor;
        const depth = $from.depth - 1;
        const details = $from.node(depth);
        const start = $from.before(depth);
        const blocks = [state.schema.nodes.paragraph.create(null, $from.parent.content)];
        details.forEach((child, _o, i) => { if (i > 0) blocks.push(child); });
        const tr = state.tr.replaceWith(start, start + details.nodeSize, blocks);
        view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 1)).scrollIntoView());
        return true;
      },
    };
  },
});

// 편집 중에는 늘 펼쳐 보인다. 읽기 화면에서 접고 편다.
export const Details = Node.create({
  name: 'details',
  group: 'block',
  content: 'detailsSummary block+',
  defining: true,
  addAttributes() {
    return { open: { default: false, parseHTML: (el: HTMLElement) => el.hasAttribute('open') || el.dataset.open === '1', renderHTML: (a: Record<string, unknown>) => (a.open ? { 'data-open': '1' } : {}) } };
  },
  parseHTML: () => [{ tag: 'details' }, { tag: 'div[data-details]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-details': '', class: 'v3-be-details' }), 0],
  markdownTokenName: 'ptDetails',
  markdownTokenizer: {
    name: 'ptDetails',
    level: 'block',
    start: (src: string) => src.search(/^<details[ >]/m),
    tokenize: (src, _tokens, lexer) => {
      const d = scanDetails(src);
      if (!d) return undefined;
      return { type: 'ptDetails', raw: d.raw, open: d.open, summary: d.summary, tokens: lexer.blockTokens(d.body) };
    },
  },
  parseMarkdown: (token, helpers) => {
    const children = (helpers.parseBlockChildren ?? helpers.parseChildren)(token.tokens ?? []);
    const title = String(token.summary ?? '');
    return helpers.createNode('details', { open: !!token.open }, [
      helpers.createNode('detailsSummary', undefined, title ? [helpers.createTextNode(title)] : []),
      ...(children.length ? children : [helpers.createNode('paragraph')]),
    ]);
  },
  renderMarkdown: (node: JSONContent, h) => {
    const [head, ...body] = node.content ?? [];
    const inner = body.map((b) => h.renderChildren([b])).join('\n\n').trim();
    return `<details${node.attrs?.open ? ' open' : ''}>\n<summary>${head ? h.renderChildren([head]) : ''}</summary>\n\n${inner ? `${inner}\n\n` : ''}</details>`;
  },
  addKeyboardShortcuts() {
    return {
      // 마지막 빈 문단에서 Enter: 접기 밖으로 나간다
      Enter: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        const depth = $from.depth - 1;
        if (!empty || $from.parent.type.name !== 'paragraph' || $from.parent.content.size || depth < 1) return false;
        const details = $from.node(depth);
        if (details.type !== this.type || $from.index(depth) !== details.childCount - 1 || details.childCount < 3) return false;
        const tr = state.tr.delete($from.before(), $from.after());
        const at = tr.mapping.map($from.after(depth));
        tr.insert(at, state.schema.nodes.paragraph.create());
        view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
        return true;
      },
    };
  },
  addCommands() {
    return {
      insertDetails: () => ({ chain, state }) => {
        const at = state.selection.$from;
        const start = at.depth ? at.before() : at.pos;
        const empty = at.parent.isTextblock && !at.parent.content.size;
        return chain().insertContentAt(empty ? { from: start, to: at.after() } : at.depth ? at.after() : at.pos, {
          type: 'details', content: [{ type: 'detailsSummary' }, { type: 'paragraph' }],
        }).setTextSelection((empty ? start : at.after()) + 2).run();
      },
    };
  },
});
