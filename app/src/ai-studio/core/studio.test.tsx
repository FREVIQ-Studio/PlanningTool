import { Conversations } from './conversations';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { SourcePane } from './SourcePane';
import { reference } from './model';
import { move, restore } from './model';
import { Studio } from './index';

import { useUnsavedGuard } from '../../lib/unsaved';
function Draft() {
  useUnsavedGuard(true, '가상 원고');
  return null;
}
const close = vi.hoisted(() => vi.fn(async (_handler: (e: { preventDefault(): void }) => void) => vi.fn()));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onCloseRequested: close }) }));
const { invoke, toast, rpc } = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn(), rpc: vi.fn() }));
const team = vi.hoisted(() => ({ projectUrl: undefined as string | undefined }));
vi.mock('../../lib/project', () => team);
vi.mock('@tauri-apps/api/core', () => ({ Channel: class {}, invoke, isTauri: () => true }));
vi.mock('../../auth/AuthProvider', () => ({
  useAuth: () => ({
    profile: { id: 'fixture', status: 'active', role: 'viewer' },
    session: {},
    offline: false,
  }),
}));
vi.mock('../../components/ui', () => ({ useToast: () => toast, useAsk: () => async () => ({}) }));
vi.mock('../../lib/api', () => ({ rpc, select: async () => ({ id: 1, head_rev_no: 1 }) }));
vi.mock('../../lib/queries', () => ({
  useDocuments: () => ({ data: [{ id: 1, title: '테스트', head_rev_id: 11 }] }),
  useRevisionList: () => ({
    data: [
      { id: 11, version_no: 1, rev_no: 2, title: '두 번째' },
      { id: 10, rev_no: 1, title: '첫 번째' },
    ],
  }),
  useRevision: (id: number) => ({
    data: {
      id,
      version_no: id === 11 ? 1 : null,
      document_id: 1,
      title: '문서',
      rev_no: id === 11 ? 2 : 1,
      content: id === 11 ? '가'.repeat(900) + '긴 문단 끝\n\n둘째 문단' : '과거 원문',
    },
  }),
}));

beforeEach(() => {
  team.projectUrl = undefined;
  localStorage.clear();
  invoke.mockReset();
  rpc.mockReset().mockResolvedValue([{ id: 'fixture', status: 'active', role: 'viewer' }]);
  toast.mockReset();
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('keeps a detached draft when closing is cancelled and releases the native listener', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const router = createMemoryRouter(
    [
      {
        path: '/studio-window/:panel',
        element: (
          <>
            <Draft />
            <Studio detached />
          </>
        ),
      },
    ],
    { initialEntries: ['/studio-window/story'] },
  );
  const { unmount } = render(<RouterProvider router={router} />);
  const handler = close.mock.calls.at(-1)![0];
  const preventDefault = vi.fn();
  handler({ preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('다시 붙이기'));
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('저장하지 않은'), 'err');
  expect(invoke).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  handler({ preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  await act(async () => unmount());
  expect(await close.mock.results.at(-1)!.value).toHaveBeenCalledOnce();
});
it('restores valid panels once and moves across tabs and zones', () => {
  const layout = restore(
    ['source', 'assistant', 'search'],
    '{"tabs":{"left":["source","source","missing"]},"height":1}',
  );
  expect(layout.tabs.left).toEqual(['source']);
  expect(layout.height).toEqual(68);
  const reordered = move(layout, 'search', 'right', 'assistant');
  expect(reordered.tabs.right).toEqual(['search', 'assistant']);
  const bottom = move(reordered, 'search', 'bottom');
  expect(bottom.active.right).toBe('assistant');
  expect(bottom.active.bottom).toBe('search');
  expect(restore(['source', 'assistant', 'search'], JSON.stringify(bottom))).toEqual(bottom);
});
function show(connected = true) {
  if (connected) localStorage.setItem('folio.studio.1.fixture.provider', 'codex');
  localStorage.setItem('folio.studio.1.fixture.layout', JSON.stringify({ active: { right: 'assistant' } }));
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: '/',
          element: (
            <>
              <Studio />
              <Conversations />
            </>
          ),
        },
      ])}
    />,
  );
  fireEvent.click(screen.getAllByRole('button', { name: 'AI 연결' })[0]);
}
it('blocks generation until a provider is selected', () => {
  show(false);
  fireEvent.change(screen.getByLabelText('질문'), { target: { value: '가상 질문' } });
  expect((screen.getByText('전송 내용 확인') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('AI 제공자'), { target: { value: 'claude' } });
  expect(screen.getByText(/Claude Code · 공식 프로그램/)).toBeTruthy();
  expect((screen.getByText('전송 내용 확인') as HTMLButtonElement).disabled).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
});
it('opens the pinned search version instead of the same numbered draft, with a precise chunk or wiki line', () => {
  const source = (version: string, blockId: string) => ({ docId: '1', revision: version, blockId });
  const view = (s: ReturnType<typeof reference>) => <SourcePane source={s} open={vi.fn()} />;
  const { container, rerender } = render(view(reference('search', source('1', 'p1-2'))));
  const hit = () => container.querySelector('.ais-hit')?.textContent?.trim();
  expect(hit()).toBe('긴 문단 끝');
  expect(screen.getByText('문서 · r2 · v1')).toBeTruthy();
  rerender(view(reference('search', source('1', 'p1'))));
  expect(hit()).toBe('가'.repeat(900));
  rerender(view(reference('knowledge', source('2', 'L3'))));
  expect(hit()).toBe('둘째 문단');
  rerender(view(reference('search', source('r1', 'p1'))));
  expect(hit()).toBe('과거 원문');
  for (const version of ['1', 'r1', 'id:10']) {
    rerender(view(reference('knowledge', source(version, 'L1'))));
    expect(hit()).toBe('과거 원문');
  }
  rerender(view(reference('search', source('2', 'p1'))));
  expect(screen.getByText('해당 리비전을 열 수 없습니다.')).toBeTruthy();
});
it('rechecks active profile before transmitting', async () => {
  rpc.mockResolvedValue([{ id: 'fixture', status: 'disabled', role: 'viewer' }]);
  show();
  fireEvent.change(screen.getByLabelText('질문'), { target: { value: '가상 질문' } });
  fireEvent.click(screen.getByText('전송 내용 확인'));
  fireEvent.click(screen.getByText('이번만 동의하고 전송'));
  await waitFor(() => expect(toast).toHaveBeenCalledWith('현재 계정으로 전송할 수 없습니다.'));
  expect(invoke).not.toHaveBeenCalled();
});
it('moves the source into a native window and docks it again', async () => {
  show();
  invoke.mockResolvedValueOnce(true).mockResolvedValue(false);
  fireEvent.click(screen.getAllByText('창 분리')[0]);
  fireEvent.click(await screen.findByText('다시 붙이기'));
  await waitFor(() => expect(screen.getByLabelText('기획서')).toBeTruthy());
  expect(invoke.mock.calls).toEqual([
    ['studio_window', { panel: 'source', action: 'open' }],
    ['studio_window', { panel: 'source', action: 'close' }],
  ]);
});
it('opens previous revisions and keeps the prompt on tab moves', () => {
  show();
  fireEvent.change(screen.getByLabelText('기획서'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('리비전'), { target: { value: 'id:10' } });
  expect(screen.getByText('과거 원문')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('질문'), { target: { value: '가상 본문' } });
  fireEvent.change(screen.getAllByLabelText('탭 위치')[1], { target: { value: 'bottom' } });
  expect(screen.getByDisplayValue('가상 본문')).toBeTruthy();
});
it('requires fresh consent before every invoke and cancels a live request', async () => {
  show();
  fireEvent.change(screen.getByLabelText('질문'), { target: { value: '가상 질문' } });
  fireEvent.click(screen.getByText('전송 내용 확인'));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('취소'));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('전송 내용 확인'));
  invoke.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(undefined);
  fireEvent.click(screen.getByText('이번만 동의하고 전송'));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      'studio_generate',
      expect.objectContaining({ provider: 'codex', prompt: '가상 질문', consent: true, readTeam: false }),
    ),
  );
  expect(screen.queryByText('이번만 동의하고 전송')).toBeNull();
  fireEvent.click(screen.getByText('끝내기'));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('studio_cancel', { id: invoke.mock.calls[0][1].id }),
  );
});

it('rejects a provider change after opening consent', async () => {
  show();
  fireEvent.change(screen.getByLabelText('질문'), { target: { value: '가상 질문' } });
  fireEvent.click(screen.getByText('전송 내용 확인'));
  localStorage.setItem('folio.studio.1.fixture.provider', 'claude');
  fireEvent.click(screen.getByText('이번만 동의하고 전송'));
  await waitFor(() => expect(toast).toHaveBeenCalledWith('전송 대상이 변경되었습니다. 다시 확인하세요.'));
  expect(invoke).not.toHaveBeenCalled();
});

it('warns about stale pt before sharing the chosen revision with this team only', async () => {
  team.projectUrl = 'https://team.invalid';
  invoke
    .mockResolvedValueOnce(true)
    .mockImplementationOnce((_, args) => {
      args.events.onmessage({ kind: 'propose', text: '제안서', request: 'p' });
      return new Promise(() => {});
    })
    .mockResolvedValue(undefined);
  show();
  fireEvent.change(screen.getByLabelText('기획서'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('리비전'), { target: { value: 'id:10' } });
  fireEvent.change(screen.getByLabelText('질문'), { target: { value: '가상 질문' } });
  fireEvent.click(screen.getByText('전송 내용 확인'));
  const send = await screen.findByText('현재 팀으로 연결하고 이번만 전송');
  expect(invoke.mock.calls).toEqual([['studio_team', { profile: 'fixture', origin: team.projectUrl }]]);
  expect(screen.getByText(/가상 질문.*과거 원문/)).toBeTruthy();
  fireEvent.click(send);
  await screen.findAllByText('제안서');
  expect(invoke).toHaveBeenCalledWith(
    'studio_generate',
    expect.objectContaining({
      profile: 'fixture',
      origin: team.projectUrl,
      prompt: expect.stringContaining('과거 원문'),
    }),
  );
  expect(rpc).toHaveBeenCalledTimes(2);
});
