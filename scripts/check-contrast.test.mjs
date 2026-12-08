// @vitest-environment node
import { expect, it } from 'vitest';
import { contrastResults } from './check-contrast.mjs';
it('밝은/어두운 테마의 본문, 상태, 링크, 강조 카드가 WCAG AA 4.5:1을 충족한다', () => {
  const failures = contrastResults().filter(({ ratio }) => ratio < 4.5);
  expect(failures).toEqual([]);
});
