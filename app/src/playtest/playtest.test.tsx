import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Build, BuildItem } from '../lib/types';

const h = vi.hoisted(() => ({
  rpc: vi.fn(), upload: vi.fn(), tables: {} as Record<string, unknown>, fail: null as unknown,
  auth: { canEdit: true, canParticipate: true, isAdmin: false, profile: { id: 'u1' } },
}));
vi.mock('../lib/api', () => ({
  ApiError: class extends Error {}, rpc: h.rpc,
  select: (build: (s: unknown) => { table: string }) => {
    const q = { table: '', select: () => q, eq: () => q, order: () => q };
    const table = build({ from: (t: string) => { q.table = t; return q; } }).table;
    return h.fail ? Promise.reject(h.fail) : Promise.resolve(h.tables[table] ?? []);
  },
}));
vi.mock('../lib/supabase', () => ({ supabase: { storage: { from: () => ({ upload: h.upload }) } } }));
vi.mock('../lib/image', () => ({ attachMime: (f: File) => f.type, prepareUpload: async (f: File) => ({ blob: f, ext: 'webp', mime: 'image/webp' }) }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => h.auth }));
vi.mock('../v040/AttachmentThumbs', () => ({ AttachmentThumbs: () => null }));
vi.mock('../lib/queries/laneB', () => ({ ISSUE_STATUS_LABEL: { todo: '할 일', done: '완료' } }));
import { canRecord, feedbackBody, typedItems } from './api';
import { PlaytestTab } from './PlaytestTab';

const build = { id: 7, name: '0.4.2', status: 'active', first_done_at: null } as unknown as Build;
const items = [{ id: 1, title: '문 열기', status: 'todo' }, { id: 2, title: '버린 것', status: 'dropped' }] as unknown as BuildItem[];
const round = { id: 70, build_id: 7, round: 1, exe_version: '0.4.2-9', note: '', status: 'open', from_round: null, created_at: '2026-12-13T01:00:00Z', created_by: 'u1',
  created_by_name: '에이든', closed_at: null, closed_by_name: null, items_total: 2, items_pass: 0, items_fail: 1, items_unchecked: 1, feedback_count: 0 };
const row = { id: 700, playtest_id: 70, sort_order: 1, item_id: 1, title: '문 열기', result: 'fail', note: '', issue_id: null, issue_title: null, issue_status: null,
  issue_deleted: null, checked_at: null, checked_by_name: null, discipline: 'dev', previous_result: null, previous_note: null };

const show = (b = build) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
  <MemoryRouter><PlaytestTab build={b} items={items} /></MemoryRouter></QueryClientProvider>);
beforeEach(() => {
  h.rpc.mockReset().mockResolvedValue(1); h.upload.mockReset().mockResolvedValue({ error: null }); h.fail = null;
  h.auth = { canEdit: true, canParticipate: true, isAdmin: false, profile: { id: 'u1' } };
  h.tables = { v_playtests: [round], v_playtest_items: [row, { ...row, id: 701, item_id: null, title: '4인 접속', result: 'unchecked' }], v_playtest_feedback: [] };
});
afterEach(cleanup);

describe('플레이테스트 규칙', () => {
  it('완료·보관 빌드는 아무도, 되돌린 빌드는 관리자만 적는다', () => {
    expect(canRecord(build, true, false)).toBe(true);
    expect(canRecord({ ...build, status: 'done' }, true, true)).toBe(false);
    expect(canRecord({ ...build, status: 'archived' }, true, true)).toBe(false);
    expect(canRecord({ ...build, first_done_at: 'x' }, true, false)).toBe(false);
    expect(canRecord({ ...build, first_done_at: 'x' }, true, true)).toBe(true);
    expect(canRecord(build, false, false)).toBe(false);
  });
  it('직접 적은 항목과 피드백 본문', () => {
    expect(typedItems(' 문 \n\n4인 접속')).toEqual([{ title: '문' }, { title: '4인 접속' }]);
    expect(feedbackBody(' 끼임 ', ['![a](att:1)'])).toBe('끼임\n\n![a](att:1)');
    expect(feedbackBody('', ['![a](att:1)'])).toBe('![a](att:1)');
  });
});

describe('플레이테스트 탭', () => {
  it('옛 서버에서는 안내만 보인다', async () => {
    h.fail = Object.assign(new Error('없음'), { code: 'PGRST205' });
    show();
    expect(await screen.findByText(/Folio 서버를 업데이트한 뒤에/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('결과를 누르면 그 항목만 보내고 바로 화면에 보인다', async () => {
    show();
    const g = await screen.findByRole('group', { name: '4인 접속 결과' });
    h.tables.v_playtest_items = [row, { ...row, id: 701, item_id: null, title: '4인 접속', result: 'pass' }];
    fireEvent.click(within(g).getByRole('button', { name: '통과' }));
    expect(h.rpc).toHaveBeenCalledWith('set_playtest_results', { p_id: 70, p_results: [{ id: 701, result: 'pass' }] });
    await waitFor(() => expect(within(screen.getByRole('group', { name: '4인 접속 결과' })).getByRole('button', { name: '통과' }).getAttribute('aria-pressed')).toBe('true'));
  });

  it('실패 항목에만 이슈로 올리기가 있고 결과는 따로 남는다', async () => {
    h.rpc.mockResolvedValue({ issue_id: 5, created: true });
    show();
    fireEvent.click(await screen.findByRole('button', { name: '문 열기 이슈로 올리기' }));
    expect(h.rpc).toHaveBeenCalledWith('promote_playtest', { p: { playtest_item_id: 700 } });
    expect(screen.queryByRole('button', { name: '4인 접속 이슈로 올리기' })).toBeNull();
  });

  it('피드백: 스크린샷은 남기기를 눌러야 올라간다', async () => {
    URL.createObjectURL = () => 'blob:x'; URL.revokeObjectURL = () => undefined;
    show();
    const input = await screen.findByRole('textbox', { name: '피드백' });
    fireEvent.change(input, { target: { value: '끼임' } });
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    fireEvent.paste(input, { clipboardData: { items: [{ kind: 'file', getAsFile: () => file }] } });
    await screen.findByRole('list', { name: '올릴 스크린샷' });
    expect(h.upload).not.toHaveBeenCalled();
    h.rpc.mockResolvedValueOnce('att-1');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('add_playtest_feedback', { p: { playtest_id: 70, playtest_item_id: null, body: '끼임\n\n![a.png](att:att-1)' } }));
    expect(h.upload.mock.calls[0][0]).toMatch(/^playtests\/70\/[0-9a-f-]{36}\.webp$/);
  });

  it('다음 회차는 실패·미확인만 가져오는 것이 기본이다', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: '다음 회차' }));
    fireEvent.click(screen.getByText('항목 2개로 시작'));
    expect(h.rpc).toHaveBeenCalledWith('create_playtest', { p: { build_id: 7, exe_version: '', note: '', close_open: true, from_playtest_id: 70, items: [] } });
  });

  it('첫 회차는 제외된 항목을 빼고 고른다', async () => {
    h.tables.v_playtests = [];
    show();
    fireEvent.click(await screen.findByRole('button', { name: '첫 회차 시작' }));
    fireEvent.click(screen.getByText('항목 1개로 시작'));
    expect(h.rpc).toHaveBeenCalledWith('create_playtest', { p: expect.objectContaining({ close_open: false, items: [{ item_id: 1 }] }) });
  });

  it('완료된 빌드에서는 읽기만 한다', async () => {
    show({ ...build, status: 'done' });
    expect(await screen.findByText(/완료되거나 보관된 빌드/)).toBeTruthy();
    await screen.findByText('문 열기');
    for (const b of within(screen.getByRole('group', { name: '문 열기 결과' })).getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('다음 회차')).toBeNull();
    expect(screen.queryByText('이슈로 올리기')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('뷰어는 결과와 피드백만 쓴다', async () => {
    h.auth = { ...h.auth, canEdit: false, profile: { id: 'u2' } };
    show();
    expect(await screen.findByRole('textbox', { name: '피드백' })).toBeTruthy();
    expect(screen.queryByText('다음 회차')).toBeNull();
    expect(screen.queryByText('회차 종료')).toBeNull();
    expect(screen.queryByRole('button', { name: '문 열기 회차에서 빼기' })).toBeNull();
  });
});
