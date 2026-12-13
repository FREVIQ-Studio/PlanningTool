// @vitest-environment node
import { expect, it } from 'vitest';
import { decompose, visible } from '../src/edit/blocks';
import { paragraphs } from '../../app/src/ai-studio/core/model';

it('matches pt blocks on repeated headings, tables, lists and whitespace', () => {
  const text = '# 시작\n\n본문\n\n## 표\n\nA | B\n---|---\n1 | 2\n\n# 시작\n\n- 다음\n';
  const parts = paragraphs(text.replaceAll('\n', '\r\n'));
  expect(parts.map((p) => p.raw).join('')).toBe(text);
  expect(parts.filter((p) => p.id).map((p) => p.id)).toEqual(visible(decompose(text)).map((b) => b.id));
});
