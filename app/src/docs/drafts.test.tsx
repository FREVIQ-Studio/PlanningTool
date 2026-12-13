import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { listDrafts, manuscriptKey, parseDraft, setAsideDraft } from '../lib/drafts';
import { newBook, validated } from '../scenario/model';

const h = vi.hoisted(() => ({ uid: 'u1', offline: false, docs: [] as unknown[], fail: false, rev: {} as Record<string, unknown>, ask: vi.fn(), toast: vi.fn(), calls: [] as string[] }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ offline: h.offline, canEdit: true, profile: { id: h.uid } }) }));
vi.mock('../lib/api', () => ({ select: async (f: (s: unknown) => unknown) => {
  const q: Record<string, unknown> = {};
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'single', 'eq', 'in']) chain[m] = (k: string, v: unknown) => { if (k) q[k] = v; return chain; };
  f({ from: (t: string) => { q.table = t; return chain; } });
  h.calls.push(q.table as string);
  if (h.fail) throw new Error('연결 실패');
  return q.table === 'v_documents' ? h.docs.filter((d) => (q.id as number[]).includes((d as { id: number }).id)) : h.rev[`${q.document_id}:${q.rev_no}`];
} }));
vi.mock('../components/ui', () => ({ useAsk: () => h.ask, useToast: () => h.toast, Loading: () => <p>확인 중</p>, ErrorBox: () => <p>오류</p> }));

const { DraftsPage } = await import('./DraftsPage');
const { OtherDrafts } = await import('./OtherDrafts');
const { draftScene, sceneSign } = await import('../canvas/canvasDraft');

const put = (key: string, v: object) => localStorage.setItem(key, JSON.stringify(v));
const show = (ui = <DraftsPage />) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
const write = vi.fn();

beforeEach(() => {
  localStorage.clear();
  Object.assign(h, { uid: 'u1', offline: false, fail: false, calls: [], docs: [{ id: 5, title: '전투', head_rev_no: 4, deleted_at: null }], rev: { '5:4': { title: '전투', content: '최신 글\n' }, '5:3': { title: '전투', content: '처음 글\n' } } });
  h.ask.mockReset().mockResolvedValue({}); h.toast.mockReset(); write.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: write } }));
  put('draft:u1:5:3', { title: '전투 고침', content: '내 초안 글\n', at: 2000 });
  put('draft:u2:5:3', { title: '남의 초안', content: '비밀', at: 3000 });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('초안 읽기', () => {
  it('내 계정의 문서·캔버스 초안만 최근 순서로 읽는다', () => {
    put('canvas-draft:u1:9:1', { title: '흐름도', json: '{}', at: 2500 });
    put('draft:u10:5:3', { title: 'x', content: 'y' });
    localStorage.setItem('drafts', 'x');
    expect(listDrafts('u1').map((d) => [d.kind, d.docId, d.baseRev, d.title])).toEqual([['canvas', 9, 1, '흐름도'], ['markdown', 5, 3, '전투 고침']]);
    expect(listDrafts(null)).toEqual([]);
    expect(parseDraft('', 'draft::5:3', '{}')).toBeNull();
  });
  it('깨진 값은 내용 없이 남겨 버릴 수 있게 한다', () => {
    expect(parseDraft('u1', 'draft:u1:5:3', '{깨짐')).toMatchObject({ docId: 5, body: null });
    expect(parseDraft('u1', 'draft:u1:5:3', 'null')).toMatchObject({ body: null });
    expect(parseDraft('u1', 'draft:u1:x:3', '{}')).toBeNull();
  });
});

describe('전에 남은 초안 옮기기', () => {
  it('같은 리비전에서 새로 고쳐도 전 초안이 함께 남는다', () => {
    expect(setAsideDraft('draft:u1:5:3')).toBe(true);
    put('draft:u1:5:3', { title: '두 번째', content: '새 글', at: 4000 });
    expect(setAsideDraft('draft:u1:5:3')).toBe(true);
    put('draft:u1:5:3', { title: '세 번째', content: '또 새 글', at: 5000 });
    expect(listDrafts('u1').map((d) => [d.docId, d.baseRev, d.title])).toEqual([[5, 3, '세 번째'], [5, 3, '두 번째'], [5, 3, '전투 고침']]);
    expect(setAsideDraft('draft:u1:7:1')).toBe(true);
  });
  it('옮기지 못하면 원래 초안을 그대로 둔다', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('가득 참'); });
    expect(setAsideDraft('draft:u1:5:3')).toBe(false);
    spy.mockRestore();
    expect(localStorage.getItem('draft:u1:5:3')).toContain('내 초안 글');
  });
});

describe('복구함', () => {
  it('최신본·고치기 시작한 리비전과 비교하고 복사한다. 서버에 쓰지 않는다', async () => {
    show();
    expect(await screen.findByText('전투 고침')).toBeTruthy();
    expect(screen.queryByText('남의 초안')).toBeNull();
    expect(screen.getByText('그 뒤 r4까지 저장됨')).toBeTruthy();
    fireEvent.click(screen.getByText('최신본과 비교'));
    expect(await screen.findByText(/최신 글/)).toBeTruthy();
    expect(screen.getByText(/\+ 내 초안 글/)).toBeTruthy();
    fireEvent.click(screen.getByText('고치기 시작한 r3'));
    expect(await screen.findByText(/처음 글/)).toBeTruthy();
    fireEvent.click(screen.getByText('복사'));
    await waitFor(() => expect(write).toHaveBeenCalledWith('내 초안 글\n'));
    expect(localStorage.getItem('draft:u1:5:3')).not.toBeNull();
    expect(new Set(h.calls)).toEqual(new Set(['v_documents', 'doc_revisions']));
  });
  it('볼 수 없는 기획서는 제목과 내용을 숨기고 버리기만 된다', async () => {
    h.docs = [];
    show();
    expect(await screen.findByText('지금은 볼 수 없는 기획서')).toBeTruthy();
    expect(screen.queryByText('전투 고침')).toBeNull();
    expect(screen.queryByText('복사')).toBeNull();
    fireEvent.click(screen.getByText('버리기'));
    expect(await screen.findByText('저장 안 된 초안이 없습니다.')).toBeTruthy();
    expect(localStorage.getItem('draft:u1:5:3')).toBeNull();
    expect(localStorage.getItem('draft:u2:5:3')).not.toBeNull();
  });
  it('열어 둔 사이 권한을 잃으면 복사하지 않는다', async () => {
    show();
    await screen.findByText('전투 고침');
    h.docs = [];
    fireEvent.click(screen.getByText('복사'));
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('지금은 볼 수 없는 기획서입니다.', 'err'));
    expect(write).not.toHaveBeenCalled();
  });
  it('오프라인이면 확인하지 못했다고 알리고 내용을 열지 않는다', () => {
    h.offline = true;
    show();
    expect(screen.getByRole('status').textContent).toContain('확인하지 못했습니다');
    expect(screen.queryByText('전투 고침')).toBeNull();
    expect(h.calls).toEqual([]);
  });
  it('취소하면 초안을 남긴다', async () => {
    h.ask.mockResolvedValue(null);
    show();
    fireEvent.click(await screen.findByText('버리기'));
    await waitFor(() => expect(h.ask).toHaveBeenCalled());
    expect(localStorage.getItem('draft:u1:5:3')).not.toBeNull();
  });
});

it('편집 화면은 스스로 불러오지 않는 초안만 알린다', () => {
  show(<OtherDrafts docId={5} offeredBase={3} />);
  expect(screen.queryByRole('status')).toBeNull();
  cleanup();
  show(<OtherDrafts docId={5} offeredBase={4} />);
  expect(screen.getByRole('link').getAttribute('href')).toBe('/drafts');
});

describe('캔버스 임시 저장', () => {
  const el = (id: string, extra: object = {}) => ({ id, type: 'rectangle', version: 1, versionNonce: 1, isDeleted: false, ...extra }) as unknown as ExcalidrawElement;
  it('아직 올리지 않은 그림만 빼고 담는다', () => {
    const ref = 'att:0f8fad5b-d9cb-469f-a165-70867728950e' as const;
    const { json, skippedImages } = draftScene([el('a'), el('b', { type: 'image', fileId: 'f1' }), el('c', { type: 'image', fileId: 'f2' })], {}, { f1: ref }, 5);
    expect(JSON.parse(json).elements.map((e: { id: string }) => e.id)).toEqual(['a', 'b']);
    expect(skippedImages).toBe(1);
  });
  it('요소가 바뀌면 서명이 달라진다', () => {
    expect(sceneSign([el('a')])).toBe(sceneSign([el('a')]));
    expect(sceneSign([el('a')])).not.toBe(sceneSign([el('a', { version: 2 })]));
  });
});

describe('시나리오 임시 원고', () => {
  const manuscript = () => {
    const book = newBook();
    book.chapters[0].memo = '혼자 보는 메모';
    book.chapters[0].scenes[0].body = '서윤은 항구로 떠났다.';
    return validated(book);
  };
  it('집필 화면의 임시 원고도 찾고 다른 계정 것은 읽지 않는다', () => {
    put(manuscriptKey('u1', 5), { title: '유리항구', content: manuscript(), base: 4, scene: 's', at: 6000 });
    put(manuscriptKey('u2', 5), { title: '남의 원고', content: 'x', base: 4 });
    expect(listDrafts('u1')[0]).toMatchObject({ kind: 'scenario', docId: 5, baseRev: 4, title: '유리항구', at: 6000 });
    expect(listDrafts('u1')).toHaveLength(2);
  });
  it('복구함은 글만 복사하고 복원은 집필 화면으로 보낸다', async () => {
    localStorage.clear();
    put(manuscriptKey('u1', 5), { title: '유리항구', content: manuscript(), base: 4, scene: 's', at: 6000 });
    show();
    expect((await screen.findByText('집필 화면에서 복원')).closest('a')?.getAttribute('href')).toBe('/docs/5/edit');
    fireEvent.click(screen.getByText('글만 복사'));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(write.mock.calls[0][0]).toContain('서윤은 항구로 떠났다.');
    expect(write.mock.calls[0][0]).not.toContain('folio-index');
    fireEvent.click(screen.getByText('최신본과 비교'));
    await screen.findByText(/서윤은 항구로 떠났다/);
    expect(document.body.textContent).not.toContain('folio-index');
    // 임시 원고는 그대로 남는다
    expect(listDrafts('u1')).toHaveLength(1);
  });
});
