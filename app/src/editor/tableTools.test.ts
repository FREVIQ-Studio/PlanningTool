import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { markdownExtensions, tidyMarkdown } from './markdownBridge';
import { canTableAction, runTableAction, tabInTable, tableCursor } from './tableTools';
import { filterSlashItems } from './slashItems';

const MD = '| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n';
let editor: Editor;
afterEach(() => editor?.destroy());
const open = (md = MD) => { editor = new Editor({ extensions: markdownExtensions(), content: md, contentType: 'markdown' }); return editor; };
const md = () => tidyMarkdown(editor.getMarkdown());
const at = (text: string) => {
  let p = -1;
  editor.state.doc.descendants((n, pos) => { if (n.isText && n.text === text) p = pos; });
  editor.commands.setTextSelection(p + 1);
};
// 저장한 마크다운을 다시 열어도 같은지
const reopen = () => { const saved = md(); editor.destroy(); open(saved); return md(); };

describe('표 행·열 늘리기와 줄이기', () => {
  it('/표로 넣은 3×3 표에 행과 열을 더한다', () => {
    open('');
    editor.commands.insertContent('/x');
    filterSlashItems('표')[0].run(editor, { from: 1, to: 3 }, { pickImage: () => {} });
    editor.commands.insertContent('가');
    expect(tableCursor(editor)).toMatchObject({ row: 0, rows: 3, cols: 3 });
    expect(runTableAction(editor, 'rowAfter')).toBe(true);
    expect(runTableAction(editor, 'colAfter')).toBe(true);
    expect(tableCursor(editor)).toMatchObject({ rows: 4, cols: 4 });
    const saved = md();
    expect(saved.split('\n').filter(Boolean)).toHaveLength(5); // 제목 행·구분선·본문 3행
    expect(saved.startsWith('| 가 |  |  |  |\n| --- | --- | --- | --- |\n')).toBe(true);
    expect(reopen()).toBe(saved);
  });

  it('행을 위·아래에, 열을 왼쪽·오른쪽에 넣는다', () => {
    open();
    at('5');
    runTableAction(editor, 'rowBefore');
    at('5');
    runTableAction(editor, 'rowAfter');
    at('5');
    runTableAction(editor, 'colBefore');
    at('5');
    runTableAction(editor, 'colAfter');
    const out = '| A |  | B |  | C |\n| --- | --- | --- | --- | --- |\n| 1 |  | 2 |  | 3 |\n|  |  |  |  |  |\n| 4 |  | 5 |  | 6 |\n|  |  |  |  |  |\n';
    expect(md()).toBe(out);
    expect(reopen()).toBe(out);
  });

  it('제목 행 위에는 행을 넣지 않고, 제목 행을 지우면 다음 행이 제목이 된다', () => {
    open();
    at('B');
    expect(canTableAction(editor, 'rowBefore')).toBe(false);
    expect(runTableAction(editor, 'rowBefore')).toBe(false);
    expect(runTableAction(editor, 'deleteRow')).toBe(true);
    expect(md()).toBe('| 1 | 2 | 3 |\n| --- | --- | --- |\n| 4 | 5 | 6 |\n');
    expect(reopen()).toBe('| 1 | 2 | 3 |\n| --- | --- | --- |\n| 4 | 5 | 6 |\n');
  });

  it('행·열·표를 지운다', () => {
    open(`앞\n\n${MD}`);
    at('5');
    runTableAction(editor, 'deleteRow');
    at('2');
    runTableAction(editor, 'deleteCol');
    expect(md()).toBe('앞\n\n| A | C |\n| --- | --- |\n| 1 | 3 |\n');
    at('C');
    runTableAction(editor, 'deleteTable');
    expect(md()).toBe('앞\n');
    expect(tableCursor(editor)).toBeNull();
  });

  it('마지막 칸에서 Tab을 누르면 새 행이 생기고 커서가 그리로 간다', () => {
    open();
    at('6');
    expect(tabInTable(editor)).toBe(true);
    expect(tableCursor(editor)).toMatchObject({ row: 3, rows: 4 });
    editor.commands.insertContent('새');
    expect(md()).toBe(`${MD}| 새 |  |  |\n`);
  });
});
