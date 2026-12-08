// 2차 버그 재현 테스트 (DESIGN 21.1). 프런트 쪽 순수 로직.
import { describe, expect, it } from 'vitest';
import { compareVersion, hasNewerVersion } from './format';
import { parseShareCode, shareCode, targetPath } from './shareCode';
import { renderMarkdown } from './markdown';
import { editorGate, publishTarget } from './docView';
import { permissions } from './perm';

describe('B13 앱 버전 비교 (문자열 비교 금지)', () => {
  it('0.10.0은 0.2.0보다 새 버전', () => {
    expect(compareVersion('0.10.0', '0.2.0')).toBeGreaterThan(0);
    expect(hasNewerVersion('0.2.0', '0.10.0')).toBe(true);
    expect(hasNewerVersion('0.10.0', '0.2.0')).toBe(false);
    expect(hasNewerVersion('0.2.0', null)).toBe(false);
    expect(hasNewerVersion('0.2.0', '0.2.0')).toBe(false);
  });
});

describe('B12 구버전 앱에서는 관리자 쓰기도 막는다', () => {
  const admin = { role: 'admin' as const, status: 'active' as const };
  it('outdated이면 isAdmin(쓰기)·canEdit 모두 false, 관리자 화면 열람은 가능', () => {
    const p = permissions(admin, true);
    expect(p.isAdmin).toBe(false);
    expect(p.canEdit).toBe(false);
    expect(p.isAdminRole).toBe(true);
  });
  it('최신이면 관리자 쓰기 가능', () => {
    expect(permissions(admin, false).isAdmin).toBe(true);
  });
});

describe('B5 보는 버전과 확정 대상', () => {
  const d = { head_rev_no: 5, publish_state: 'published_with_changes' as const, deleted_at: null, latest_version_no: 2 };
  it('옛 버전(v1)을 보는 중에는 확정 버튼을 내지 않는다', () => {
    expect(publishTarget(d, { version: 1, tab: 'published' })).toBeNull();
  });
  it('확정본 탭에서도 내지 않는다 (초안을 안 본 상태)', () => {
    expect(publishTarget(d, { tab: 'published' })).toBeNull();
  });
  it('초안 탭에서는 보고 있는 리비전 번호를 대상으로 한다', () => {
    expect(publishTarget(d, { tab: 'draft', viewedRevNo: 5 })).toEqual({ revNo: 5, nextVersion: 3 });
  });
  it('화면의 초안이 최신이 아니면(새로 고치기 전) 확정하지 않는다', () => {
    expect(publishTarget(d, { tab: 'draft', viewedRevNo: 4 })).toBeNull();
  });
  it('확정본만 있는 문서는 대상 없음', () => {
    expect(publishTarget({ ...d, publish_state: 'published' }, { tab: 'draft', viewedRevNo: 5 })).toBeNull();
  });
});

describe('B9 편집기: 조회 실패·삭제 문서', () => {
  it('문서 조회 오류면 로딩이 아니라 오류', () => {
    expect(editorGate({ docLoading: false, docError: new Error('x'), doc: undefined, headLoading: false, base: null })).toBe('error');
  });
  it('삭제된 문서는 편집 불가', () => {
    expect(editorGate({ docLoading: false, docError: null, doc: { deleted_at: '2026-12-01' }, headLoading: false, base: null })).toBe('deleted');
  });
  it('기준 리비전을 잡기 전까지는 로딩', () => {
    expect(editorGate({ docLoading: false, docError: null, doc: { deleted_at: null }, headLoading: true, base: null })).toBe('loading');
    expect(editorGate({ docLoading: false, docError: null, doc: { deleted_at: null }, headLoading: false, base: 3 })).toBe('ready');
  });
});

describe('B6 옛 ITEM 공유 링크', () => {
  it('항목 버전 공유 코드에 문서 id를 함께 담는다', () => {
    expect(shareCode({ kind: 'item', id: 45, version: 2, docId: 12 })).toBe('ITEM-45@DOC-12@v2');
    expect(parseShareCode('ITEM-45@DOC-12@v2')).toEqual({ kind: 'item', id: 45, version: 2, docId: 12 });
    expect(targetPath({ kind: 'item', id: 45, version: 2, docId: 12 })).toBe('/items/45/v/2?doc=12');
  });
  it('예전 형식(ITEM-45@v2)도 계속 연다', () => {
    expect(parseShareCode('ITEM-45@v2')).toEqual({ kind: 'item', id: 45, version: 2 });
  });
});

describe('B8 본문 링크', () => {
  it('planningtool:// 내부 링크를 지우지 않는다', () => {
    expect(renderMarkdown('[조사](planningtool://open/DOC-12@v3)')).toContain('href="planningtool://open/DOC-12@v3"');
  });
  it('http: 링크는 클릭할 수 없는 글자로 (https만 연다)', () => {
    const html = renderMarkdown('[옛 사이트](http://example.com)');
    expect(html).not.toContain('href="http://example.com"');
    expect(html).toContain('옛 사이트');
  });
  it('mailto는 남긴다 (클릭 시 주소 복사)', () => {
    expect(renderMarkdown('[메일](mailto:a@b.c)')).toContain('href="mailto:a@b.c"');
  });
});
