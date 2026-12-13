import { describe, expect, it } from 'vitest';
import { docLinkMarkdown, docLinkQuery, filterLinkDocs } from './docLink';
import { docRefs, renderMarkdown } from './markdown';

const docs = [{ id: 12, title: '전투 기획' }, { id: 120, title: '경제' }, { id: 3, title: '보스 전투' }];

describe('[[ 문서 링크', () => {
  it('커서 앞의 [[검색어만 찾는다', () => {
    expect(docLinkQuery('참고 [[전투 기', 9)).toEqual({ start: 3, query: '전투 기' });
    expect(docLinkQuery('[[전투]] 뒤', 8)).toBeNull();
    expect(docLinkQuery('[[전투\n다음', 7)).toBeNull();
    expect(docLinkQuery('[전투', 3)).toBeNull();
  });
  it('제목·초성·띄어쓰기 없는 검색·번호로 찾는다', () => {
    expect(filterLinkDocs(docs, '전투').map((d) => d.id)).toEqual([12, 3]);
    expect(filterLinkDocs(docs, '전투기획').map((d) => d.id)).toEqual([12]);
    expect(filterLinkDocs(docs, 'ㅂㅅ').map((d) => d.id)).toEqual([3]);
    expect(filterLinkDocs(docs, 'DOC-12').map((d) => d.id)).toEqual([12, 120]);
    expect(filterLinkDocs(docs, '').length).toBe(3);
  });
  it('특수 글자가 든 제목도 글자 그대로 보이고 역참조 규칙에 잡힌다', () => {
    const md = docLinkMarkdown({ id: 12, title: 'A|B [수정] *v2* <x> & `c`' });
    const el = document.createElement('div');
    el.innerHTML = renderMarkdown(md);
    expect(el.querySelector('a')!.textContent).toBe('A|B [수정] *v2* <x> & `c`');
    expect(el.querySelector('a')!.getAttribute('href')).toBe('planningtool://open/DOC-12');
    expect(docRefs(md)).toEqual([12]);
  });
});
