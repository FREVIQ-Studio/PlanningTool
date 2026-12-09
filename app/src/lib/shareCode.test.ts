import { describe, expect, it } from 'vitest';
import { parseShareCode, shareCode, shareText, targetPath } from './shareCode';

describe('parseShareCode', () => {
  it.each([
    ['DOC-12', { kind: 'doc', id: 12 }],
    ['doc-12@v3', { kind: 'doc', id: 12, version: 3 }],
    ['ITEM-45', { kind: 'item', id: 45 }],
    ['ITEM-45@v2', { kind: 'item', id: 45, version: 2 }],
    ['ISSUE-18', { kind: 'issue', id: 18 }],
    ['BUILD-0.0.3', { kind: 'build', name: '0.0.3' }],
    ['BUILD-0.0.10-Hotfix', { kind: 'build', name: '0.0.10-hotfix' }],
    ['planningtool://open/ITEM-45@v2', { kind: 'item', id: 45, version: 2 }],
    ['[기획툴] 조사 시스템 v2 — ITEM-45@v2  planningtool://open/ITEM-45@v2', { kind: 'item', id: 45, version: 2 }],
    ['메신저에서 복사: DOC-7 확인 부탁', { kind: 'doc', id: 7 }],
  ])('%s', (input, want) => {
    expect(parseShareCode(input)).toEqual(want);
  });
  it.each(['', 'DOC-0', 'DOC-12@v0', 'ITEM-x', 'ITEM-45@DOC-12', 'ISSUE-18@v2', 'BUILD-0.0.02', 'BUILD-v1', 'https://example.com'])('잘못된 코드 %s', (input) => {
    expect(parseShareCode(input)).toBeNull();
  });
});

describe('shareText', () => {
  it('코드와 딥링크를 함께 복사', () => {
    expect(shareText('조사 시스템', { kind: 'item', id: 45, version: 2 }))
      .toBe('[Folio] 조사 시스템 v2 — ITEM-45@v2  planningtool://open/ITEM-45@v2');
    expect(shareCode({ kind: 'build', name: '0.0.3' })).toBe('BUILD-0.0.3');
    expect(targetPath({ kind: 'issue', id: 18 })).toBe('/issues/18');
  });
});
