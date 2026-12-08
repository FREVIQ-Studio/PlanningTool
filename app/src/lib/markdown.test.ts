import { describe, expect, it } from 'vitest';
import { attachmentRefs, renderMarkdown } from './markdown';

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

describe('attachmentRefs', () => {
  it('본문에서 첨부 id를 중복 없이 뽑는다', () => {
    expect(attachmentRefs(`![a](att:${ID}) [b](att:${ID.toUpperCase()})`)).toEqual([ID]);
  });
});
