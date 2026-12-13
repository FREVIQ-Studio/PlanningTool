// 블록 편집기(TipTap)와 마크다운 본문 사이의 변환 규칙.
// 저장 형식은 계속 마크다운이다. 리비전·확정·AI 초안·내보내기가 모두 마크다운을 그대로 쓴다.
import { Editor, type AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import Image from '@tiptap/extension-image';
import Paragraph from '@tiptap/extension-paragraph';
import { renderMarkdown } from '../lib/markdown';
import { CalloutBlockquote, Details, DetailsSummary } from './docBlocks';

// 앱의 마크다운 렌더러(marked)와 같은 규칙: GFM + 줄바꿈 한 번은 <br>
const MARKED_OPTIONS = { gfm: true, breaks: true };

// 이미지만 있는 문단도 문단으로 둔다. 기본 동작은 이미지를 블록으로 꺼내는데,
// 앱 이미지는 줄 안(inline) 노드라 문서 구조가 깨진다 (marked도 <p><img></p>로 그린다)
const baseParseParagraph = Paragraph.config.parseMarkdown!;
const InlineImageParagraph = Paragraph.extend({
  parseMarkdown: (token, helpers) => {
    const tokens = token.tokens ?? [];
    if (tokens.length === 1 && tokens[0].type === 'image') return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens));
    return baseParseParagraph.call({ name: 'paragraph', options: Paragraph.options, storage: undefined, parent: undefined }, token, helpers);
  },
});

export function markdownExtensions(image: AnyExtension = Image.configure({ inline: true })): AnyExtension[] {
  return [
    StarterKit.configure({
      // 앱 마크다운에 없는 밑줄(++text++)은 만들지 않는다
      underline: false,
      paragraph: false,
      blockquote: false,
      // 링크를 눌러도 편집기 창이 이동하지 않게. 자동 링크는 본문을 바꾸므로 끈다
      link: { openOnClick: false, autolink: false, linkOnPaste: true },
    }),
    InlineImageParagraph,
    CalloutBlockquote,
    Details,
    DetailsSummary,
    Markdown.configure({ markedOptions: MARKED_OPTIONS }),
    TableKit.configure({ table: { resizable: false } }),
    TaskList,
    TaskItem.configure({ nested: true }),
    image,
  ];
}

// 편집기가 내놓은 마크다운을 사람이 쓴 모양에 가깝게 다듬는다 (리비전 비교가 덜 시끄럽게).
// - 표 칸의 정렬용 공백을 없앤다
// - 줄 끝 두 칸(강제 줄바꿈)을 없앤다: 앱은 breaks: true라 줄바꿈 한 번이 곧 <br>
// - 빈 줄은 최대 한 줄
// 코드 블록 안은 건드리지 않는다.
export function tidyMarkdown(md: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  let blank = 0;
  for (const line of md.replace(/\r\n?/g, '\n').split('\n')) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) fence = null;
      continue;
    }
    if (f) { fence = f[1]; blank = 0; out.push(line); continue; }
    if (!line.trim()) {
      if (++blank > 1 || out.length === 0) continue;
      out.push('');
      continue;
    }
    blank = 0;
    let l = line.replace(/ {2,}$/, '');
    const quote = /^(?:\s*>)+\s*(?=\|)/.exec(l)?.[0] ?? ''; // 인용문·콜아웃 안의 표
    const row = l.slice(quote.length);
    if (/^\s*\|.*\|\s*$/.test(row)) l = quote + tidyRow(row);
    out.push(l);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.length ? `${out.join('\n')}\n` : '';
}

function tidyRow(line: string): string {
  const indent = /^\s*/.exec(line)?.[0] ?? '';
  const inner = line.trim().slice(1, -1);
  const cells = inner.split(/(?<!\\)\|/).map((c) => {
    const t = c.trim();
    const sep = /^(:?)-+(:?)$/.exec(t);
    return sep ? `${sep[1]}---${sep[2]}` : t;
  });
  return `${indent}| ${cells.join(' | ')} |`;
}

// 마크다운 → 블록 → 마크다운
export function roundtripMarkdown(md: string): string {
  const editor = new Editor({ extensions: markdownExtensions(), content: md, contentType: 'markdown' });
  try {
    return tidyMarkdown(editor.getMarkdown());
  } finally {
    editor.destroy();
  }
}

function normalizeHtml(html: string): string {
  return html
    .replace(/>\s+</g, '><')
    .replace(/\s+/g, ' ')
    .replace(/<br>\s*/g, '<br>')
    .replace(/<p><\/p>/g, '')
    .trim();
}

const comments = (md: string) => (md.match(/<!--[\s\S]*?-->/g) ?? []).join('\n');

// 블록 편집기로 열어도 보이는 결과가 같은지 (같지 않으면 마크다운 모드로 연다).
// 주석은 화면에 안 보이지만 AI 스튜디오의 시나리오 구역(folio-story) 같은 데이터가 들어 있어, 사라지면 안전하지 않다.
// 실패하면 안전하게 false.
export function isBlockSafe(md: string): boolean {
  if (!md.trim()) return true;
  try {
    const back = roundtripMarkdown(md);
    return comments(md) === comments(back) && normalizeHtml(renderMarkdown(md)) === normalizeHtml(renderMarkdown(back));
  } catch {
    return false;
  }
}
