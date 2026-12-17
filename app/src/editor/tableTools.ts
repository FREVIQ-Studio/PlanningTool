// 표 편집 명령 (행·열 추가와 삭제). 표 도구 막대와 오른쪽 클릭 메뉴가 같이 쓴다.
// 저장 형식은 GFM 마크다운이라 첫 행은 늘 제목 행이어야 한다:
// - 제목 행 위에는 행을 넣지 않는다 (넣으면 다시 열 때 빈 제목 행이 생긴다)
// - 제목 행을 지우면 다음 행을 제목 행으로 올린다
import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export type TableActionKey = 'rowBefore' | 'rowAfter' | 'colBefore' | 'colAfter' | 'deleteRow' | 'deleteCol' | 'deleteTable';

export type TableAction = { key: TableActionKey; label: string; danger?: boolean };

export const TABLE_ACTIONS: TableAction[] = [
  { key: 'rowBefore', label: '위에 행 추가' },
  { key: 'rowAfter', label: '아래에 행 추가' },
  { key: 'colBefore', label: '왼쪽에 열 추가' },
  { key: 'colAfter', label: '오른쪽에 열 추가' },
  { key: 'deleteRow', label: '행 삭제', danger: true },
  { key: 'deleteCol', label: '열 삭제', danger: true },
  { key: 'deleteTable', label: '표 삭제', danger: true },
];

export type TableCursor = { tablePos: number; row: number; rows: number; cols: number };

/** 커서가 들어 있는 표와 행 위치. 표 밖이면 null */
export function tableCursor(editor: Editor): TableCursor | null {
  const $from = editor.state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name !== 'table') continue;
    // d+1은 행(tableRow)
    const row = $from.depth > d ? $from.index(d) : 0;
    return { tablePos: $from.before(d), row, rows: node.childCount, cols: node.firstChild?.childCount ?? 0 };
  }
  return null;
}

export function canTableAction(editor: Editor, key: TableActionKey): boolean {
  const t = tableCursor(editor);
  if (!t || !editor.isEditable) return false;
  if (key === 'rowBefore') return t.row > 0;
  return true;
}

export function runTableAction(editor: Editor, key: TableActionKey): boolean {
  const t = tableCursor(editor);
  if (!t || !canTableAction(editor, key)) return false;
  const c = editor.chain().focus();
  switch (key) {
    case 'rowBefore': return c.addRowBefore().run();
    case 'rowAfter': return c.addRowAfter().run();
    case 'colBefore': return c.addColumnBefore().run();
    case 'colAfter': return c.addColumnAfter().run();
    case 'deleteRow':
      if (t.rows <= 1) return c.deleteTable().run();
      // 제목 행을 지우면 남은 첫 행이 제목 행이 된다
      return t.row === 0 ? c.deleteRow().toggleHeaderRow().run() : c.deleteRow().run();
    case 'deleteCol':
      return t.cols <= 1 ? c.deleteTable().run() : c.deleteColumn().run();
    case 'deleteTable': return c.deleteTable().run();
  }
}

/**
 * 표 안의 Tab: 다음 칸으로, 마지막 칸이면 아래에 행을 더하고 새 행 첫 칸으로 간다.
 * TipTap 기본 Tab도 행을 더하지만 한 체인 안의 goToNextCell이 새 행을 보지 못해 커서가 제자리에 남는다.
 */
export function tabInTable(editor: Editor): boolean {
  if (!tableCursor(editor)) return false;
  if (editor.commands.goToNextCell()) return true;
  if (!editor.isEditable || !editor.can().addRowAfter()) return false;
  return editor.commands.addRowAfter() && editor.commands.goToNextCell();
}

/** 커서가 있는 표에 pt-table-active를 붙인다. 표 위에 도구 막대 자리를 비워 앞 문단을 가리지 않게 */
export const ActiveTable = Extension.create({
  name: 'ptActiveTable',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey('ptActiveTable'),
      props: {
        decorations: (state) => {
          const $from = state.selection.$from;
          for (let d = $from.depth; d > 0; d--) {
            const node = $from.node(d);
            if (node.type.name !== 'table') continue;
            const pos = $from.before(d);
            return DecorationSet.create(state.doc, [Decoration.node(pos, pos + node.nodeSize, { class: 'pt-table-active' })]);
          }
          return null;
        },
      },
    })];
  },
});
