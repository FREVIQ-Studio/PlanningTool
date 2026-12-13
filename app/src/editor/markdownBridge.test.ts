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
    expect(isBlockSafe('<div>상자</div>\n\n내용\n')).toBe(false);
    // 블록 편집기가 버리는 주석(시나리오 구역 등)이 있으면 마크다운 모드로 연다
    expect(isBlockSafe('앞 글\n\n<!-- folio-story:v1 {"a":1} -->\n\n### 장면\n\n<!-- /folio-story -->\n')).toBe(false);
    expect(isBlockSafe('```html\n<!-- 예시 -->\n```\n')).toBe(true);
  });

  it('tidyMarkdown은 표 공백·강제 줄바꿈·빈 줄을 정리하고 코드 블록은 그대로 둔다', () => {
    const raw = 'a  \nb\n\n\n\n|  이름  | 값   |\n| ----- | --- |\n|  HP | 1 |\n\n```\nx  \n\n\n| a  |\n```\n';
    expect(tidyMarkdown(raw)).toBe('a\nb\n\n| 이름 | 값 |\n| --- | --- |\n| HP | 1 |\n\n```\nx  \n\n\n| a  |\n```\n');
  });
});

const CALLOUT = '> [!NOTE]\n> 내용 **굵게**\n>\n> - 가\n> - 나\n';
const DETAILS = '<details>\n<summary>수식 &lt;A&gt; &amp; 예시</summary>\n\n본문 DOC-12\n\n- 가\n\n```\n</details>\n```\n\n</details>\n';

describe('콜아웃·접기·문서 링크 왕복', () => {
  const same: Record<string, string> = {
    콜아웃: CALLOUT,
    '콜아웃 다섯 종류': ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'].map((k) => `> [!${k}]\n> ${k} 내용`).join('\n\n') + '\n',
    '내용 없는 콜아웃': '> [!TIP]\n',
    '목록으로 시작하는 콜아웃': '> [!WARNING]\n>\n> 1. 가\n> 2. 나\n',
    '표가 든 콜아웃': '> [!CAUTION]\n>\n> | 이름 | 값 |\n> | --- | --- |\n> | HP | 100 |\n',
    '콜아웃 안의 인용': '> [!NOTE]\n> 가\n>\n> > 나\n',
    '보통 인용문': '> 인용문\n',
    접기: DETAILS,
    '펼친 접기': '<details open>\n<summary>펼침</summary>\n\n내용\n\n</details>\n\n뒤 문단\n',
    '접기 안의 접기와 콜아웃': '<details>\n<summary>바깥</summary>\n\n<details>\n<summary>안</summary>\n\n> [!TIP]\n> 팁\n\n</details>\n\n끝\n\n</details>\n',
    '문서 링크': '[전투 \\[수정\\] 기획](DOC-12) 그리고 [수치표](DOC-3@v2) 참고\n',
  };
  for (const [name, md] of Object.entries(same)) {
    it(`${name}: 같은 마크다운으로 되돌리고 블록 편집을 허용한다`, () => {
      expect(roundtripMarkdown(md)).toBe(md);
      expect(isBlockSafe(md)).toBe(true);
      const editor = new Editor({ extensions: markdownExtensions(), content: md, contentType: 'markdown' });
      expect(() => editor.state.doc.check()).not.toThrow();
      editor.destroy();
    });
  }

  it('한 줄로 쓴 접기도 열고, 두 번째부터는 바뀌지 않는다', () => {
    const md = '<details><summary>접기</summary>\n\n내용\n\n</details>\n';
    expect(isBlockSafe(md)).toBe(true);
    const once = roundtripMarkdown(md);
    expect(once).toBe('<details>\n<summary>접기</summary>\n\n내용\n\n</details>\n');
    expect(roundtripMarkdown(once)).toBe(once);
  });

  it('이전 앱이 \\[!NOTE\\]로 바꿔 저장한 콜아웃도 콜아웃으로 읽는다', () => {
    const old = CALLOUT.replace('[!NOTE]', '\\[!NOTE\\]');
    expect(isBlockSafe(old)).toBe(true);
    expect(roundtripMarkdown(old)).toBe(CALLOUT);
  });

  it('그대로 옮길 수 없는 접기는 마크다운 모드로 둔다', () => {
    expect(isBlockSafe('<details>\n<summary>빈 줄 없음</summary>\n내용 **굵게**\n</details>\n')).toBe(false);
    expect(isBlockSafe('<details>\n<summary><b>서식</b></summary>\n\n내용\n\n</details>\n')).toBe(false);
    expect(isBlockSafe('<details>\n<summary>안 닫음</summary>\n\n내용\n')).toBe(false);
  });
});

describe('슬래시 명령', () => {
  it('한글·영문으로 찾는다', () => {
    expect(filterSlashItems('').length).toBe(19);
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
    expect(run('callout-warning')).toBe('> [!WARNING]\n> 값\n');
    expect(run('toggle')).toBe('<details>\n<summary>값</summary>\n\n</details>\n');
    editor.destroy();
  });
});

describe('콜아웃·접기 편집', () => {
  let editor: Editor;
  const open = (md: string) => { editor = new Editor({ extensions: markdownExtensions(), content: md, contentType: 'markdown' }); return editor; };
  const md = () => tidyMarkdown(editor.getMarkdown());
  const key = (k: string) => editor.view.someProp('handleKeyDown', (f) => f(editor.view, new KeyboardEvent('keydown', { key: k })));
  const at = (text: string) => { let pos = 0; editor.state.doc.descendants((n, p) => { if (n.isText && n.text!.startsWith(text)) pos = p; }); return pos; };
  afterEach(() => editor.destroy());

  it('콜아웃 안에서 다른 콜아웃을 고르면 겹치지 않고 종류만 바뀐다', () => {
    open('> [!NOTE]\n> 내용\n').commands.setTextSelection(3);
    editor.commands.setCallout('caution');
    expect(md()).toBe('> [!CAUTION]\n> 내용\n');
  });

  it('접기 제목에서 Enter는 뒤 글자를 본문으로 내리고, 맨 앞 Backspace는 접기를 푼다', () => {
    open('<details>\n<summary>제목뒤</summary>\n\n내용\n\n</details>\n');
    editor.commands.setTextSelection(at('제목뒤') + 2);
    key('Enter');
    expect(md()).toBe('<details>\n<summary>제목</summary>\n\n뒤\n\n내용\n\n</details>\n');
    editor.commands.setTextSelection(at('제목'));
    key('Backspace');
    expect(md()).toBe('제목\n\n뒤\n\n내용\n');
    expect(() => editor.state.doc.check()).not.toThrow();
  });

  it('접기를 넣고 Enter만으로 제목 → 내용 → 바깥 글로 이어 쓴다', () => {
    open('').commands.insertDetails();
    for (const [text, enters] of [['제목', 1], ['내용', 2], ['바깥', 0]] as const) {
      editor.commands.insertContent(text);
      for (let i = 0; i < enters; i++) key('Enter');
    }
    expect(md()).toBe('<details>\n<summary>제목</summary>\n\n내용\n\n</details>\n\n바깥\n');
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
