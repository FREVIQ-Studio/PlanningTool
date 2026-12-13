import { describe, expect, it } from 'vitest';
import { attachmentRefs, docRefs, renderMarkdown } from './markdown';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('renderMarkdown', () => {
  it('att: 이미지는 data-att-id로 바뀌고 src가 없다', () => {
    const html = renderMarkdown(`![도면](att:${ID})`);
    expect(html).toContain(`data-att-id="${ID}"`);
    expect(html).not.toContain('src=');
  });
  it('att: 링크도 data-att-id로', () => {
    const html = renderMarkdown(`[사양서](att:${ID})`);
    expect(html).toContain(`data-att-id="${ID}"`);
    expect(html).not.toContain('href="att:');
  });
  it('스크립트·이벤트 속성·javascript: 링크 제거', () => {
    const html = renderMarkdown('<script>alert(1)</script><img src=x onerror="alert(1)"><a href="javascript:alert(1)">x</a><div onclick="x()">d</div>');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror|onclick/i);
    expect(html).not.toMatch(/javascript:/i);
  });
  it('외부 이미지는 불러오지 않고 링크로', () => {
    const html = renderMarkdown('![x](https://tracker.example/p.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('href="https://tracker.example/p.png"');
  });
  it('임의 data- 속성과 style은 지움', () => {
    const html = renderMarkdown('<p data-x="1" style="color:red">t</p>');
    expect(html).not.toContain('data-x');
    expect(html).not.toContain('style=');
  });
  it('표와 줄바꿈 (GFM)', () => {
    expect(renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |')).toContain('<table>');
  });
});

describe('콜아웃·접기', () => {
  it('콜아웃은 종류와 이름을 붙인 인용문이 되고, 모르는 종류는 보통 인용문이다', () => {
    const html = renderMarkdown('> [!WARNING]\n> **주의** DOC-12');
    expect(html).toContain('class="pt-callout pt-callout-warning"');
    expect(html).toContain('<p class="pt-callout-title">주의</p>');
    expect(html).toContain('<strong>주의</strong>');
    expect(html).toContain('planningtool://open/DOC-12');
    expect(html).not.toContain('[!WARNING]');
    expect(renderMarkdown('> [!ETC]\n> 내용')).not.toContain('pt-callout');
    expect(renderMarkdown('> [!NOTE] 같은 줄 글')).not.toContain('pt-callout');
  });
  it('접기 안의 마크다운을 그리고 위험한 속성은 지운다', () => {
    const html = renderMarkdown('<details open ontoggle="x()">\n<summary>제목</summary>\n\n**굵게**\n\n</details>');
    expect(html).toMatch(/<details open="">/);
    expect(html).toContain('<strong>굵게</strong>');
    expect(html).not.toContain('ontoggle');
  });
});

describe('attachmentRefs', () => {
  it('본문에서 첨부 id를 중복 없이 뽑는다', () => {
    expect(attachmentRefs(`![a](att:${ID}) [b](att:${ID.toUpperCase()})`)).toEqual([ID]);
  });
});

describe('문서 간 링크 (DOC-12 등)', () => {
  it('본문의 공유 코드는 앱 안 링크가 된다', () => {
    const html = renderMarkdown('조사 규칙은 DOC-12@v3 와 ITEM-45, BUILD-0.0.3 참고');
    expect(html).toContain('href="planningtool://open/DOC-12@v3"');
    expect(html).toContain('href="planningtool://open/ITEM-45"');
    expect(html).toContain('href="planningtool://open/BUILD-0.0.3"');
  });
  it('코드 블록·인라인 코드·링크 안에서는 바꾸지 않는다', () => {
    const html = renderMarkdown('`DOC-1` 과\n\n```\nDOC-2\n```\n\n[DOC-3 설명](https://x.example)');
    expect(html).not.toContain('open/DOC-1');
    expect(html).not.toContain('open/DOC-2');
    expect(html).not.toContain('open/DOC-3');
  });
  it('단어 중간(XDOC-1)은 무시', () => {
    expect(renderMarkdown('XDOC-1 DOC-1x')).not.toContain('planningtool://');
  });
  it('[설명](DOC-12) 링크도 앱 안으로', () => {
    expect(renderMarkdown('[조사](DOC-12)')).toContain('href="planningtool://open/DOC-12"');
  });
  it('docRefs는 참조 문서 id를 중복 없이', () => {
    expect(docRefs('DOC-1, DOC-1@v2, ITEM-3@DOC-7@v1, XDOC-9')).toEqual([1, 7]);
  });
});
