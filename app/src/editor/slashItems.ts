// '/' 명령으로 넣을 수 있는 블록 목록
import type { Editor, Range } from '@tiptap/core';
import { CALLOUT_LABEL, type CalloutKind } from '../lib/callout';
import './docBlocks';

export type SlashItem = {
  key: string;
  label: string;
  hint: string;
  icon: string;
  keywords: string[];
  run: (editor: Editor, range: Range, ctx: { pickImage: () => void }) => void;
};

const callout = (kind: CalloutKind, icon: string, hint: string): SlashItem => ({
  key: `callout-${kind}`, label: `콜아웃 · ${CALLOUT_LABEL[kind]}`, hint, icon, keywords: ['callout', kind, '콜아웃', '강조', CALLOUT_LABEL[kind]],
  run: (e, r) => e.chain().focus().deleteRange(r).setCallout(kind).run(),
});

export const SLASH_ITEMS: SlashItem[] = [
  { key: 'text', label: '본문', hint: '일반 문단', icon: '¶', keywords: ['text', 'paragraph', '문단', '본문', '텍스트'],
    run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run() },
  { key: 'h1', label: '제목 1', hint: '큰 제목', icon: 'H1', keywords: ['h1', 'heading', 'title', '제목', '헤딩'],
    run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 1 }).run() },
  { key: 'h2', label: '제목 2', hint: '중간 제목', icon: 'H2', keywords: ['h2', 'heading', 'title', '제목', '헤딩'],
    run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 2 }).run() },
  { key: 'h3', label: '제목 3', hint: '작은 제목', icon: 'H3', keywords: ['h3', 'heading', 'title', '제목', '헤딩'],
    run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 3 }).run() },
  { key: 'bullet', label: '글머리 목록', hint: '• 항목', icon: '•', keywords: ['bullet', 'list', 'ul', '목록', '글머리', '리스트'],
    run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run() },
  { key: 'ordered', label: '번호 목록', hint: '1. 항목', icon: '1.', keywords: ['number', 'ordered', 'ol', 'list', '번호', '목록', '리스트'],
    run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run() },
  { key: 'task', label: '체크리스트', hint: '☐ 할 일', icon: '☑', keywords: ['todo', 'task', 'check', '체크', '할일', '할 일', '체크리스트'],
    run: (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run() },
  { key: 'table', label: '표', hint: '3×3 표', icon: '▦', keywords: ['table', 'grid', '표', '테이블'],
    run: (e, r) => e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { key: 'image', label: '이미지·PDF', hint: '파일 첨부', icon: '🖼', keywords: ['image', 'img', 'picture', 'pdf', 'file', '이미지', '사진', '그림', '첨부', '파일'],
    run: (e, r, ctx) => { e.chain().focus().deleteRange(r).run(); ctx.pickImage(); } },
  { key: 'code', label: '코드', hint: '코드 블록', icon: '</>', keywords: ['code', 'codeblock', '코드'],
    run: (e, r) => e.chain().focus().deleteRange(r).setCodeBlock().run() },
  { key: 'quote', label: '인용', hint: '인용문', icon: '❝', keywords: ['quote', 'blockquote', '인용'],
    run: (e, r) => e.chain().focus().deleteRange(r).setBlockquote().run() },
  { key: 'toggle', label: '접기', hint: '제목을 눌러 펼치는 내용', icon: '▸', keywords: ['toggle', 'details', 'fold', '접기', '토글', '펼치기'],
    run: (e, r) => e.chain().focus().deleteRange(r).insertDetails().run() },
  callout('note', 'ℹ', '알아 둘 내용'),
  callout('tip', '✓', '도움이 되는 방법'),
  callout('important', '★', '꼭 지킬 규칙'),
  callout('warning', '!', '조심할 점'),
  callout('caution', '⛔', '하면 안 되는 일'),
  { key: 'doclink', label: '기획서 링크', hint: '[[ 로 찾아 넣기', icon: '🔗', keywords: ['link', 'doc', '링크', '기획서', '문서'],
    run: (e, r) => e.chain().focus().deleteRange(r).insertContent('[[').run() },
  { key: 'divider', label: '구분선', hint: '가로줄', icon: '—', keywords: ['divider', 'hr', 'line', 'rule', '구분선', '구분', '선'],
    run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
];

export function filterSlashItems(query: string, items: SlashItem[] = SLASH_ITEMS): SlashItem[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, '');
  if (!q) return items;
  return items.filter((it) => [it.label, ...it.keywords].some((k) => k.toLowerCase().replace(/\s+/g, '').includes(q)));
}
