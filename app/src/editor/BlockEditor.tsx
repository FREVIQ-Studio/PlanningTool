// 노션식 블록 편집기 (TipTap). 값은 마크다운으로 주고받는다.
// - '/' 명령으로 블록 넣기, 왼쪽 손잡이로 블록 끌어 옮기기(Alt+Shift+↑↓도 가능)
// - 첨부 이미지(att:)는 사용자 세션으로 내려받아 보여 준다. 외부 이미지는 불러오지 않는다
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor } from '@tiptap/react';
import { Extension, type Editor, type Range } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { Placeholder } from '@tiptap/extensions';
import Image from '@tiptap/extension-image';
import { BetweenHorizontalEnd, BetweenHorizontalStart, BetweenVerticalEnd, BetweenVerticalStart, Columns3, GripVertical, Plus, Rows3, Trash2 } from 'lucide-react';
import { loadAttachment } from '../components/MarkdownView';
import { looksLikeSheet, tsvToMarkdown } from '../lib/tables';
import { markdownExtensions, tidyMarkdown } from './markdownBridge';
import { docLinkExtension, DocLinkMenu, type DocLinkState } from './docLinkSuggest';
import type { LinkDoc } from '../lib/docLink';
import { filterSlashItems, SLASH_ITEMS, type SlashItem } from './slashItems';
import { ActiveTable, canTableAction, runTableAction, TABLE_ACTIONS, tabInTable, tableCursor, type TableActionKey } from './tableTools';
import './blockEditor.css';
import '../docs/docBody.css';

const ATT = /^att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export type BlockEditorApi = { insertMarkdown: (md: string) => void; focus: () => void };

type Props = {
  initial: string;
  uid: string;
  onChange: (markdown: string) => void;
  onUpload: (file: File) => void;
  onPickImage: () => void;
  onSheetPaste?: (truncated: boolean) => void;
  apiRef?: RefObject<BlockEditorApi | null>;
  /** [[ 로 찾을 기획서 */
  linkDocs?: LinkDoc[];
};

type SlashState = { items: SlashItem[]; index: number; rect: DOMRect | null; range: Range };

const TABLE_ICONS: Record<TableActionKey, typeof Plus> = {
  rowBefore: BetweenHorizontalStart, rowAfter: BetweenHorizontalEnd, colBefore: BetweenVerticalStart, colAfter: BetweenVerticalEnd,
  deleteRow: Rows3, deleteCol: Columns3, deleteTable: Trash2,
};

// 블록 위·아래 옮기기 (손잡이를 못 쓰는 경우의 키보드 대안)
export function moveBlock(editor: Editor, dir: -1 | 1): boolean {
  const { state } = editor;
  const { selection, doc } = state;
  const $from = selection.$from;
  const isNodeSel = selection instanceof NodeSelection && $from.depth === 0;
  if ($from.depth === 0 && !isNodeSel) return false;
  const pos = isNodeSel ? selection.from : $from.before(1);
  const index = $from.index(0);
  const node = doc.child(index);
  const target = index + dir;
  if (target < 0 || target >= doc.childCount) return false;
  const neighbor = doc.child(target);
  // 끝의 빈 문단(편집기가 늘 붙여 두는 자리)과는 바꾸지 않는다
  if (target === doc.childCount - 1 && neighbor.type.name === 'paragraph' && neighbor.content.size === 0) return false;
  const tr = state.tr.delete(pos, pos + node.nodeSize);
  const insertAt = dir < 0 ? pos - neighbor.nodeSize : pos + neighbor.nodeSize;
  tr.insert(insertAt, node);
  if (isNodeSel) tr.setSelection(NodeSelection.create(tr.doc, insertAt));
  else tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(insertAt + (selection.from - pos), tr.doc.content.size))));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

const BlockKeys = Extension.create({
  name: 'ptBlockKeys',
  // 표의 기본 Tab보다 먼저 받는다
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Alt-Shift-ArrowUp': () => moveBlock(this.editor, -1),
      'Alt-Shift-ArrowDown': () => moveBlock(this.editor, 1),
      Tab: () => tabInTable(this.editor),
    };
  },
});

export function BlockEditor({ initial, uid, onChange, onUpload, onPickImage, onSheetPaste, apiRef, linkDocs }: Props) {
  const [slash, setSlash] = useState<SlashState | null>(null);
  const slashRef = useRef<SlashState | null>(null);
  const commandRef = useRef<((item: SlashItem) => void) | null>(null);
  const cb = useRef({ onChange, onUpload, onPickImage, onSheetPaste });
  cb.current = { onChange, onUpload, onPickImage, onSheetPaste };
  const plainPaste = useRef(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [handle, setHandle] = useState<{ top: number; pos: number } | null>(null);
  // 커서가 표 안에 있으면 표 위에 도구 막대, 칸에서 오른쪽 클릭하면 같은 메뉴
  const [tableBar, setTableBar] = useState<{ top: number; left: number; row: number } | null>(null);
  const [tableMenu, setTableMenu] = useState<{ x: number; y: number } | null>(null);

  const linkDocsRef = useRef<LinkDoc[]>([]);
  linkDocsRef.current = linkDocs ?? [];
  const [docLink, setDocLink] = useState<DocLinkState | null>(null);
  const docLinkRef = useRef<DocLinkState | null>(null);
  const updateDocLink = (s: DocLinkState | null) => { docLinkRef.current = s; setDocLink(s); };

  const updateSlash = (s: SlashState | null) => { slashRef.current = s; setSlash(s); };

  const extensions = useMemo(() => {
    const AttImage = Image.extend({
      addNodeView() {
        return ({ node }) => {
          const src = String(node.attrs.src ?? '');
          const alt = String(node.attrs.alt ?? '');
          const m = ATT.exec(src);
          if (!m) {
            // 외부 이미지는 불러오지 않는다 (CSP·추적). 자리만 보여 준다
            const span = document.createElement('span');
            span.className = 'v3-be-extimg';
            span.textContent = `🖼 ${alt || src}`;
            span.title = src;
            return { dom: span };
          }
          const img = document.createElement('img');
          img.alt = alt;
          img.className = 'att-loading';
          let url: string | null = null;
          let dead = false;
          loadAttachment(uid, m[1].toLowerCase()).then((blob) => {
            if (dead) return;
            img.classList.remove('att-loading');
            if (!blob) { img.alt = `[첨부를 불러올 수 없음] ${alt}`; img.classList.add('att-missing'); return; }
            url = URL.createObjectURL(blob);
            img.src = url;
          });
          return { dom: img, destroy() { dead = true; if (url) URL.revokeObjectURL(url); } };
        };
      },
    }).configure({ inline: true });

    const Slash = Extension.create({
      name: 'ptSlash',
      addProseMirrorPlugins() {
        return [Suggestion<SlashItem, SlashItem>({
          editor: this.editor,
          char: '/',
          pluginKey: new PluginKey('ptSlash'),
          allowSpaces: false,
          items: ({ query }) => filterSlashItems(query),
          command: ({ editor, range, props }) => props.run(editor, range, { pickImage: () => cb.current.onPickImage() }),
          render: () => {
            const sync = (p: SuggestionProps<SlashItem, SlashItem>) => {
              commandRef.current = p.command;
              const prev = slashRef.current;
              updateSlash({ items: p.items, index: prev && prev.items.length === p.items.length ? Math.min(prev.index, p.items.length - 1) : 0, rect: p.clientRect?.() ?? null, range: p.range });
            };
            return {
              onStart: sync,
              onUpdate: sync,
              onExit: () => { commandRef.current = null; updateSlash(null); },
              onKeyDown: ({ event }: SuggestionKeyDownProps) => {
                // 한글 조합 중 Enter·방향키는 조합 확정에 쓴다
                if (event.isComposing || event.keyCode === 229) return false;
                const s = slashRef.current;
                if (!s) return false;
                if (event.key === 'Escape') { updateSlash(null); return true; }
                if (!s.items.length) return false;
                if (event.key === 'ArrowDown') { updateSlash({ ...s, index: (s.index + 1) % s.items.length }); return true; }
                if (event.key === 'ArrowUp') { updateSlash({ ...s, index: (s.index - 1 + s.items.length) % s.items.length }); return true; }
                if (event.key === 'Enter' || event.key === 'Tab') { commandRef.current?.(s.items[s.index]); return true; }
                return false;
              },
            };
          },
        })];
      },
    });

    // 파일 붙여넣기·끌어다 놓기는 첨부로, 시트 칸 붙여넣기는 표로
    const PasteRules = Extension.create({
      name: 'ptPaste',
      addProseMirrorPlugins() {
        const editor = this.editor;
        return [new Plugin({
          key: new PluginKey('ptPaste'),
          props: {
            handleKeyDown: (_v, e) => { plainPaste.current = e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v'; return false; },
            handlePaste: (_v, e) => {
              const asText = plainPaste.current;
              plainPaste.current = false;
              const f = [...(e.clipboardData?.files ?? [])][0];
              if (f) { cb.current.onUpload(f); return true; }
              const text = e.clipboardData?.getData('text/plain') ?? '';
              if (!asText && looksLikeSheet(text)) {
                const t = tsvToMarkdown(text);
                editor.commands.insertContent(t.markdown, { contentType: 'markdown' });
                cb.current.onSheetPaste?.(t.truncated);
                return true;
              }
              return false;
            },
            handleDrop: (view, e) => {
              if (view.dragging) return false;
              const f = e.dataTransfer?.files?.[0];
              if (!f) return false;
              e.preventDefault();
              cb.current.onUpload(f);
              return true;
            },
          },
        })];
      },
    });

    return [
      ...markdownExtensions(AttImage),
      Placeholder.configure({
        placeholder: ({ node }) => node.type.name === 'heading' ? '제목' : "'/'를 눌러 제목·목록·표·이미지 등을 넣으세요",
        showOnlyCurrent: true,
      }),
      Slash,
      docLinkExtension(() => linkDocsRef.current, docLinkRef, updateDocLink),
      PasteRules,
      BlockKeys,
      ActiveTable,
    ];
  }, [uid]);

  const editor = useEditor({
    extensions,
    content: initial,
    contentType: 'markdown',
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: { attributes: { class: 'markdown v3-be-doc', spellcheck: 'false', 'aria-label': '기획서 본문 (블록 편집)' } },
    onUpdate: ({ editor: e }) => cb.current.onChange(tidyMarkdown(e.getMarkdown())),
  }, [extensions]);

  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      const wrap = wrapRef.current;
      const t = editor.isDestroyed ? null : tableCursor(editor);
      const dom = t && editor.view.nodeDOM(t.tablePos);
      if (!wrap || !t || !(dom instanceof HTMLElement)) { setTableBar(null); return; }
      const r = dom.getBoundingClientRect();
      const w = wrap.getBoundingClientRect();
      const next = { top: r.top - w.top, left: r.left - w.left, row: t.row };
      setTableBar((prev) => prev && prev.top === next.top && prev.left === next.left && prev.row === next.row ? prev : next);
    };
    sync();
    editor.on('transaction', sync);
    window.addEventListener('resize', sync);
    return () => { editor.off('transaction', sync); window.removeEventListener('resize', sync); };
  }, [editor]);

  useEffect(() => {
    if (!tableMenu) return;
    const close = () => setTableMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', onKey); };
  }, [tableMenu]);

  const onTableAction = (key: TableActionKey) => {
    setTableMenu(null);
    if (editor && !editor.isDestroyed) runTableAction(editor, key);
  };

  // 표 칸에서 오른쪽 클릭: 그 칸으로 커서를 옮기고 행·열 메뉴를 연다
  const onContextMenu = (e: React.MouseEvent) => {
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    const cell = (e.target as HTMLElement).closest('td, th');
    if (!cell || !editor.view.dom.contains(cell)) return;
    let hit: number | null = null;
    try { hit = editor.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? null; } catch { /* 좌표로 못 찾으면 칸 시작 */ }
    if (hit == null) {
      const target = (e.target as HTMLElement).closest('p') ?? cell;
      try { hit = editor.view.posAtDOM(target, 0); } catch { hit = null; }
    }
    const sel = editor.state.selection;
    // 여러 칸을 고른 채 오른쪽 클릭하면 선택을 그대로 둔다
    if (hit != null && sel.empty) editor.chain().focus().setTextSelection(hit).run();
    else editor.commands.focus();
    if (!tableCursor(editor)) return;
    e.preventDefault();
    setTableMenu({ x: Math.min(e.clientX, window.innerWidth - 200), y: Math.min(e.clientY, window.innerHeight - 280) });
  };

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      insertMarkdown: (md) => {
        if (!editor || editor.isDestroyed) return;
        // 커서가 글 안에 없으면(편집기 밖에서 첨부 버튼을 누른 경우) 끝에 붙인다
        const inText = editor.state.selection.$from.parent.isTextblock;
        editor.chain().focus(inText ? undefined : 'end').insertContent(md, { contentType: 'markdown' }).run();
      },
      focus: () => { editor?.commands.focus(); },
    };
    return () => { apiRef.current = null; };
  }, [editor, apiRef]);

  // 마우스가 있는 최상위 블록 옆에 손잡이를 띄운다
  const onMouseMove = (e: React.MouseEvent) => {
    if (!editor || editor.isDestroyed) return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    const view = editor.view;
    const block = ([...view.dom.children] as HTMLElement[]).find((el) => {
      const r = el.getBoundingClientRect();
      return e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4;
    });
    if (!block) return;
    let pos: number;
    try {
      const $p = view.state.doc.resolve(view.posAtDOM(block, 0));
      pos = $p.depth ? $p.before(1) : $p.pos;
    } catch { return; }
    if (!view.state.doc.nodeAt(pos)) return;
    const top = block.getBoundingClientRect().top - wrap.getBoundingClientRect().top;
    if (!handle || handle.pos !== pos || handle.top !== top) setHandle({ top, pos });
  };

  const blockDom = (pos: number): HTMLElement | null => {
    const d = editor?.view.nodeDOM(pos);
    return d instanceof HTMLElement ? d : null;
  };

  const onDragStart = (e: React.DragEvent) => {
    if (!editor || !handle) return;
    const view = editor.view;
    const sel = NodeSelection.create(view.state.doc, handle.pos);
    view.dispatch(view.state.tr.setSelection(sel));
    const slice = sel.content();
    const { dom, text } = view.serializeForClipboard(slice);
    e.dataTransfer.clearData();
    e.dataTransfer.setData('text/html', dom.innerHTML);
    e.dataTransfer.setData('text/plain', text);
    e.dataTransfer.effectAllowed = 'copyMove';
    const el = blockDom(handle.pos);
    if (el) e.dataTransfer.setDragImage(el, 0, 0);
    view.dragging = { slice, move: true };
  };

  const selectBlock = () => {
    if (!editor || !handle) return;
    editor.chain().focus().setNodeSelection(handle.pos).run();
  };

  const addBelow = () => {
    if (!editor || !handle) return;
    const node = editor.state.doc.nodeAt(handle.pos);
    if (!node) return;
    const at = handle.pos + node.nodeSize;
    editor.chain().insertContentAt(at, { type: 'paragraph', content: [{ type: 'text', text: '/' }] }).setTextSelection(at + 2).focus().run();
  };

  const menu = slash && slash.rect && (
    <div className="v3-be-slash" role="listbox" aria-label="블록 넣기"
      style={{ top: Math.min(slash.rect.bottom + 6, window.innerHeight - 320), left: Math.min(slash.rect.left, window.innerWidth - 280) }}>
      {slash.items.length === 0 && <div className="v3-be-slash-empty">맞는 블록이 없습니다</div>}
      {slash.items.map((it, i) => (
        <button key={it.key} type="button" role="option" aria-selected={i === slash.index}
          className={i === slash.index ? 'active' : ''}
          onMouseEnter={() => updateSlash({ ...slash, index: i })}
          onMouseDown={(ev) => { ev.preventDefault(); commandRef.current?.(it); }}>
          <span className="v3-be-slash-icon" aria-hidden>{it.icon}</span>
          <span><b>{it.label}</b><small>{it.hint}</small></span>
        </button>
      ))}
    </div>
  );

  const tableButtons = (withLabel: boolean) => TABLE_ACTIONS.map((a, i) => {
    const Icon = TABLE_ICONS[a.key];
    const disabled = !editor || !canTableAction(editor, a.key);
    const title = a.key === 'rowBefore' && disabled ? '제목 행 위에는 행을 넣을 수 없습니다' : a.label;
    return [
      i > 0 && a.danger && !TABLE_ACTIONS[i - 1].danger ? <span key={`${a.key}-sep`} className="v3-be-table-sep" role="separator" /> : null,
      <button key={a.key} type="button" role={withLabel ? 'menuitem' : undefined} className={a.danger ? 'danger' : undefined}
        title={title} aria-label={withLabel ? undefined : a.label} disabled={disabled}
        onMouseDown={(ev) => { ev.preventDefault(); ev.stopPropagation(); }}
        onClick={() => onTableAction(a.key)}>
        <Icon size={14} aria-hidden />{withLabel && <span>{a.label}</span>}
      </button>,
    ];
  });

  return (
    <div className="v3-be" ref={wrapRef} onMouseMove={onMouseMove} onMouseLeave={() => setHandle(null)} onContextMenu={onContextMenu}>
      {handle && (
        <div className="v3-be-handle" style={{ top: handle.top }}>
          <button type="button" className="v3-be-handle-btn" title="아래에 블록 추가" aria-label="아래에 블록 추가" onClick={addBelow}><Plus size={14} /></button>
          <button type="button" className="v3-be-handle-btn grip" title="끌어서 옮기기 · 눌러서 선택 (Alt+Shift+↑↓)" aria-label="블록 옮기기"
            draggable onDragStart={onDragStart} onClick={selectBlock}><GripVertical size={14} /></button>
        </div>
      )}
      <EditorContent editor={editor} />
      {tableBar && editor?.isEditable && (
        <div className="v3-be-tablebar" role="toolbar" aria-label="표 편집" style={{ top: tableBar.top, left: tableBar.left }}
          onMouseDown={(ev) => ev.preventDefault()}>
          {tableButtons(false)}
        </div>
      )}
      {tableMenu && createPortal(
        <div className="v3-be-tablemenu" role="menu" aria-label="표 편집" style={{ top: tableMenu.y, left: tableMenu.x }}
          onMouseDown={(ev) => { ev.preventDefault(); ev.stopPropagation(); }} onContextMenu={(ev) => ev.preventDefault()}>
          {tableButtons(true)}
          <div className="v3-be-tablemenu-hint">마지막 칸에서 Tab을 누르면 아래에 행이 생깁니다</div>
        </div>, document.body)}
      {menu && createPortal(menu, document.body)}
      {docLink && <DocLinkMenu state={docLink} onHover={(index) => updateDocLink({ ...docLink, index })} />}
    </div>
  );
}

export { SLASH_ITEMS };
