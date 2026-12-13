import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { renderMarkdown } from '../lib/markdown';
import { DocToc } from './DocToc';

afterEach(cleanup);
const show = (md: string, title = '전투') => render(<DocToc title={title} contentKey={md}>
  <div className="doc-body"><div className="markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(md) }} /></div></DocToc>);
const openToc = () => { fireEvent.click(screen.getByRole('button', { name: /목차/ })); return screen.getByRole('navigation', { name: '목차' }); };

describe('자동 목차', () => {
  it('문서 제목과 같은 첫 제목은 빼고 단계를 맞춰 보여 준다', () => {
    show('# 전투\n\n## 규칙\n\n### 쿨타임\n\n## 수치\n');
    const nav = openToc();
    expect([...nav.querySelectorAll('li')].map((li) => [li.textContent, li.dataset.depth])).toEqual([['규칙', '0'], ['쿨타임', '1'], ['수치', '0']]);
  });
  it('제목이 적으면 목차를 두지 않는다', () => {
    show('## 하나\n\n## 둘\n');
    expect(screen.queryByRole('button', { name: /목차/ })).toBeNull();
  });
  it('접힌 블록 안의 제목을 누르면 펼치고 그리로 간다', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { container } = show('## 가\n\n## 나\n\n<details>\n<summary>예시</summary>\n\n## 다\n\n</details>\n');
    fireEvent.click(within(openToc()).getByText('다'));
    expect(container.querySelector('details')!.open).toBe(true);
    expect(scroll.mock.instances[0]).toBe(container.querySelector('details h2'));
  });
});
