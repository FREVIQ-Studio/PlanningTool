import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentRow, IssueDetailRow, IssueSpecLinkRow } from '../lib/types';

const doc = (id: number, title: string, latest: number | null, extra: object = {}) => ({ id, title, latest_version_no: latest, head_rev_no: 9, head_rev_id: id * 100,
  latest_published_rev_id: latest ? id * 10 + latest : null, publish_state: latest ? 'published' : 'draft', deleted_at: null, kind: 'markdown', ...extra }) as unknown as DocumentRow;
const h = vi.hoisted(() => ({ docs: [] as unknown[], uid: 'u1', narrow: false }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ offline: false, profile: { id: h.uid } }) }));
vi.mock('../lib/queries', () => ({
  useDocuments: () => ({ data: h.docs }), useDocument: (id: number) => ({ data: (h.docs as DocumentRow[]).find((d) => d.id === id) }),
  useRevision: (id: number | null) => ({ data: id ? { id, version_no: null, title: '', content: `초안 ${id}` } : undefined }),
  useRevisionByVersion: (id: number, v?: number) => ({ data: v ? { id: id * 10 + v, version_no: v, title: '', content: `본문 DOC-${id} v${v}` } : undefined }),
  useRevisionList: (id: number) => ({ data: [{ id: id * 10 + 1, version_no: 1 }, { id: id * 100, version_no: null }, { id: id * 10 + 2, version_no: 2 }] }),
}));
vi.mock('../components/DocBody', () => ({ DocBody: ({ revision }: { revision: { content: string } }) => <article>{revision.content}</article> }));
vi.mock('../components/ui', () => ({ Loading: () => <p>불러오는 중</p>, ErrorBox: () => <p>오류</p> }));

const { IssueDocSide } = await import('./IssueDocSide');
const { SideBySidePage } = await import('./SideBySidePage');
const { FavoriteButton, FavoriteDocs } = await import('./favorites');
const { issueRefs, parseSide, refChoices } = await import('./sideRefs');

const issue = (extra: object = {}) => ({ id: 1, item_document_id: null, item_pinned_version_no: null, item_title: null, ...extra }) as unknown as IssueDetailRow;
const spec = (id: number, base: number, extra: object = {}) => ({ document_id: id, document_title: `기획 ${id}`, linked_version_no: base, document_deleted_at: null, ...extra }) as unknown as IssueSpecLinkRow;

beforeEach(() => {
  localStorage.clear(); h.uid = 'u1'; h.narrow = false;
  h.docs = [doc(1, '기획 1', 2), doc(2, '기획 2', 1), doc(3, '초안뿐', null)];
  vi.stubGlobal('matchMedia', () => ({ matches: h.narrow, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('기준 이름', () => {
  it('고정된 버전만 기준이라고 부르고, 기준이 없으면 최신본을 참고라고 쓴다', () => {
    expect(refChoices({ docId: 1, title: '', base: 1, from: 'issue' }, 2).map((c) => c.label)).toEqual(['기준 v1', '최신 v2']);
    expect(refChoices({ docId: 1, title: '', base: 2, from: 'item' }, 2).map((c) => c.label)).toEqual(['항목 기준 v2']);
    for (const latest of [2, null]) for (const c of refChoices({ docId: 1, title: '', base: null, from: 'item' }, latest)) {
      expect(c.label).toMatch(/^참고/);
      expect(c.label).not.toContain('기준');
    }
  });
  it('이슈에 연결한 기획서가 먼저고, 삭제된 기획서는 빠진다', () => {
    const docs = h.docs as DocumentRow[];
    expect(issueRefs(issue({ item_document_id: 2, item_pinned_version_no: 1 }), [spec(1, 1), spec(5, 1, { document_deleted_at: 'x' })], docs).map((r) => [r.docId, r.base, r.from]))
      .toEqual([[1, 1, 'issue'], [2, 1, 'item']]);
    expect(issueRefs(issue({ item_document_id: 1 }), [spec(1, 1)], docs)).toHaveLength(1);
  });
  it('주소 값을 읽는다', () => {
    expect(parseSide('12@v3')).toEqual({ docId: 12, ver: 'v3' });
    expect(parseSide('12')).toEqual({ docId: 12, ver: null });
    for (const bad of [null, '', '0', 'x', '12@', '12@v0', '12@latest']) expect(parseSide(bad)).toBeNull();
  });
});

describe('이슈 옆 기획서', () => {
  const show = (i = issue(), specs: IssueSpecLinkRow[] = []) => render(<MemoryRouter><IssueDocSide issue={i} specs={specs}><input aria-label="이슈 입력" /></IssueDocSide></MemoryRouter>);
  it('기준 버전을 먼저 보여 주고 최신으로 바꿔 볼 수 있다. 여닫아도 이슈 입력은 남는다', () => {
    show(issue(), [spec(1, 1)]);
    fireEvent.change(screen.getByLabelText('이슈 입력'), { target: { value: '쓰던 글' } });
    fireEvent.click(screen.getByRole('button', { name: /기획서 옆에 보기/ }));
    expect(screen.getByText('본문 DOC-1 v1')).toBeTruthy();
    fireEvent.click(screen.getByText('최신 v2'));
    expect(screen.getByText('본문 DOC-1 v2')).toBeTruthy();
    expect((screen.getByLabelText('이슈 입력') as HTMLInputElement).value).toBe('쓰던 글');
    cleanup();
    show(issue(), [spec(1, 1)]); // 연 상태를 기억한다
    expect(screen.getByText('본문 DOC-1 v1')).toBeTruthy();
  });
  it('기준이 없는 이슈는 기준이라고 쓰지 않는다', () => {
    localStorage.setItem('folio.issue-side', '1');
    show(issue({ item_document_id: 1 }));
    expect(screen.getByText('참고 · 최신 v2')).toBeTruthy();
    expect(screen.getByText('고정된 기준 버전이 없습니다')).toBeTruthy();
    cleanup();
    show();
    expect(screen.getByText(/연결된 기획서가 없습니다/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('옆에 볼 기획서'), { target: { value: '3' } });
    expect(screen.getByText('초안 300')).toBeTruthy();
    expect(screen.getByText('참고 · 확정 전 초안')).toBeTruthy();
  });
  it('좁은 창에서는 접힌 채로 시작한다', () => {
    localStorage.setItem('folio.issue-side', '1');
    h.narrow = true;
    show(issue(), [spec(1, 1)]);
    expect(screen.queryByText('본문 DOC-1 v1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /기획서 옆에 보기/ }));
    expect(screen.getByText('본문 DOC-1 v1')).toBeTruthy();
  });
});

describe('나란히 보기 화면', () => {
  let where = '';
  const Where = () => { where = useLocation().search; return null; };
  const show = (q: string) => render(<MemoryRouter initialEntries={[`/docs/side${q}`]}><SideBySidePage /><Where /></MemoryRouter>);
  it('두 기획서를 보이고, 고른 것을 주소에 남긴다', () => {
    show('?a=1@v1&b=2');
    expect(screen.getByText('본문 DOC-1 v1')).toBeTruthy();
    expect(screen.getByText('본문 DOC-2 v1')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('둘째 기획서'), { target: { value: '1' } });
    expect(where).toBe('?a=1%40v1&b=1');
    expect(screen.getByText('바뀐 곳 비교').closest('a')!.getAttribute('href')).toBe('/docs/1/diff?a=11&b=12');
    fireEvent.click(screen.getByText(/좌우 바꾸기/));
    expect(where).toBe('?a=1&b=1%40v1');
  });
  it('좁으면 하나씩 본다', () => {
    h.narrow = true;
    show('?a=1@v1&b=2');
    expect(screen.queryByText('본문 DOC-2 v1')).toBeNull();
    fireEvent.click(screen.getByText('둘째'));
    expect(screen.getByText('본문 DOC-2 v1')).toBeTruthy();
  });
});

describe('즐겨찾기', () => {
  it('계정별로 저장하고 사이드바에 바로 보인다. 삭제된 기획서는 빠진다', () => {
    const ui = <MemoryRouter><FavoriteButton docId={2} title="기획 2" /><FavoriteDocs /></MemoryRouter>;
    const r = render(ui);
    expect(screen.queryByText('즐겨찾기')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '기획 2 즐겨찾기에 넣기' }));
    expect(screen.getByRole('link').getAttribute('href')).toBe('/docs/2');
    expect(localStorage.getItem('doc-favs:u1')).toBe('[2]');
    h.uid = 'u2'; r.unmount(); const r2 = render(ui);
    expect(screen.queryByRole('link')).toBeNull();
    h.uid = 'u1'; h.docs = [doc(2, '기획 2', 1, { deleted_at: 'x' })]; r2.unmount(); render(ui);
    expect(screen.queryByRole('link')).toBeNull();
    act(() => {});
  });
});
