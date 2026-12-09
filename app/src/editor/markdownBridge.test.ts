import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { isBlockSafe, markdownExtensions, roundtripMarkdown, tidyMarkdown } from './markdownBridge';
import { filterSlashItems } from './slashItems';
import { moveBlock } from './BlockEditor';

const SAMPLE = `# 조사 시스템

개요 문단입니다. **굵게** 와 *기울임* 그리고 \`코드\`, ~~취소~~.
다음 줄(한 줄 바꿈).

## 목록

- 하나
- 둘
  - 둘-하위

1. 첫째
2. 둘째

- [ ] 할 일
- [x] 끝난 일

> 인용문

---

| 이름 | 값 |
| --- | --- |
| HP | 100 |
| 공격 | 12 |

\`\`\`ts
const a = 1;


const b = 2;
\`\`\`

![스크린샷](att:0f8fad5b-d9cb-469f-a165-70867728950e)

[첨부.pdf](att:1f8fad5b-d9cb-469f-a165-70867728950e) 그리고 DOC-12@v3, ITEM-45 참고. [링크](https://example.com)
`;

describe('마크다운 하위 호환', () => {
  it('기존 서식을 같은 마크다운으로 되돌린다', () => {
    expect(roundtripMarkdown(SAMPLE)).toBe(SAMPLE);
  });

  it('두 번 거쳐도 그대로다 (저장할 때마다 바뀌지 않음)', () => {
    const once = roundtripMarkdown(SAMPLE);
    expect(roundtripMarkdown(once)).toBe(once);
  });

  it('첨부·공유 코드·링크를 보존한다', () => {
    const out = roundtripMarkdown(SAMPLE);
    expect(out).toContain('![스크린샷](att:0f8fad5b-d9cb-469f-a165-70867728950e)');
    expect(out).toContain('[첨부.pdf](att:1f8fad5b-d9cb-469f-a165-70867728950e)');
    expect(out).toContain('DOC-12@v3, ITEM-45');
  });

  it('불러온 문서 구조가 올바르다 (이미지만 있는 문단 포함)', () => {
    const editor = new Editor({ extensions: markdownExtensions(), content: SAMPLE, contentType: 'markdown' });
    expect(() => editor.state.doc.check()).not.toThrow();
    editor.destroy();
  });

  it('줄 안의 이미지도 그대로 둔다', () => {
    const md = '앞 ![a](att:0f8fad5b-d9cb-469f-a165-70867728950e) 뒤\n';
    expect(roundtripMarkdown(md)).toBe(md);
  });

  it('보이는 결과가 같은 문서는 블록 편집을 허용하고, HTML이 섞이면 막는다', () => {
    expect(isBlockSafe(SAMPLE)).toBe(true);
    expect(isBlockSafe('')).toBe(true);
    expect(isBlockSafe('제목 줄\n===\n\n* 별표 목록\n')).toBe(true);
    expect(isBlockSafe('<details><summary>접기</summary>\n\n내용\n\n</details>\n')).toBe(false);
  });

  it('tidyMarkdown은 표 공백·강제 줄바꿈·빈 줄을 정리하고 코드 블록은 그대로 둔다', () => {
    const raw = 'a  \nb\n\n\n\n|  이름  | 값   |\n| ----- | --- |\n|  HP | 1 |\n\n```\nx  \n\n\n| a  |\n```\n';
    expect(tidyMarkdown(raw)).toBe('a\nb\n\n| 이름 | 값 |\n| --- | --- |\n| HP | 1 |\n\n```\nx  \n\n\n| a  |\n```\n');
  });
});

describe('슬래시 명령', () => {
  it('한글·영문으로 찾는다', () => {
    expect(filterSlashItems('').length).toBe(12);
    expect(filterSlashItems('제목').map((i) => i.key)).toEqual(['h1', 'h2', 'h3']);
    expect(filterSlashItems('표').map((i) => i.key)).toEqual(['table']);
    expect(filterSlashItems('체크').map((i) => i.key)).toEqual(['task']);
    expect(filterSlashItems('code').map((i) => i.key)).toEqual(['code']);
    expect(filterSlashItems('구분').map((i) => i.key)).toEqual(['divider']);
    expect(filterSlashItems('zzz')).toEqual([]);
  });

  it('명령이 마크다운 블록을 만든다', () => {
    const editor = new Editor({ extensions: markdownExtensions(), content: '' , contentType: 'markdown' });
    const all = filterSlashItems('');
    const run = (key: string) => {
      editor.commands.setContent('', { contentType: 'markdown' });
      editor.commands.insertContent('/x');
      all.find((i) => i.key === key)!.run(editor, { from: 1, to: 3 }, { pickImage: () => {} });
      editor.commands.insertContent('값');
      return tidyMarkdown(editor.getMarkdown());
    };
    expect(run('h2')).toBe('## 값\n');
    expect(run('bullet')).toBe('- 값\n');
    expect(run('ordered')).toBe('1. 값\n');
    expect(run('task')).toBe('- [ ] 값\n');
    expect(run('quote')).toBe('> 값\n');
    expect(run('code')).toBe('```\n값\n```\n');
    expect(run('table')).toMatch(/^\| 값 \|  \|  \|\n\| --- \| --- \| --- \|/);
    expect(run('divider')).toContain('---');
    editor.destroy();
  });
});

describe('블록 옮기기', () => {
  let editor: Editor | null = null;
  afterEach(() => { editor?.destroy(); editor = null; });

  it('Alt+Shift+↑↓와 같은 moveBlock이 최상위 블록 순서를 바꾼다', () => {
    editor = new Editor({ extensions: markdownExtensions(), content: '# 가\n\n나\n\n- 다\n', contentType: 'markdown' });
    editor.commands.setTextSelection(1);
    expect(moveBlock(editor, 1)).toBe(true);
    expect(tidyMarkdown(editor.getMarkdown())).toBe('나\n\n# 가\n\n- 다\n');
    expect(moveBlock(editor, 1)).toBe(true);
    expect(tidyMarkdown(editor.getMarkdown())).toBe('나\n\n- 다\n\n# 가\n');
    expect(moveBlock(editor, 1)).toBe(false);
    expect(moveBlock(editor, -1)).toBe(true);
    expect(tidyMarkdown(editor.getMarkdown())).toBe('나\n\n# 가\n\n- 다\n');
  });
});
