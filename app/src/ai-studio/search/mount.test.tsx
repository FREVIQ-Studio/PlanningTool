import { act, fireEvent, within, waitFor } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { mount } from './index';
const state = vi.hoisted(() => ({
  active: true,
  auth: (_e: string) => {},
  rows: {
    builds: [{ id: 7, name: '테스트' }],
    v_documents: [
      {
        id: 1,
        title: '상점',
        head_rev_id: 11,
        head_rev_no: 3,
        deleted_at: null,
        latest_published_rev_id: 11,
        latest_version_no: 1,
      },
    ],
    v_build_items: [],
    doc_revisions: [
      { id: 11, document_id: 1, rev_no: 3, version_no: 1, title: '상점', content: '포션은 50골드' },
    ],
  },
}));
const native = vi.hoisted(() => vi.fn(async (_name: string, _args?: { install: boolean }) => false));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native }));
vi.mock('../../lib/supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (cb: typeof state.auth) => {
        state.auth = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
    },
  },
}));
vi.mock('../../lib/api', () => ({
  rpc: async () => [{ id: 'fake', role: 'viewer', status: state.active ? 'active' : 'disabled' }],
  select: async (fn: Function) =>
    fn({
      from: (table: keyof typeof state.rows) => ({
        select() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        in() {
          return this;
        },
        abortSignal() {
          return state.rows[table];
        },
      }),
    }),
}));
let dispose: () => void;
afterEach(() => {
  act(() => dispose());
  state.active = true;
});
async function setup() {
  const host = document.body.appendChild(document.createElement('div'));
  const ctx = {
    aiTarget: '테스트 제공자',
    notify: vi.fn(),
    generate: vi.fn(async () =>
      JSON.stringify({
        answer: '50골드입니다.',
        sources: [{ docId: '1', revision: '1', blockId: 'p1', quote: '포션은 50골드' }],
      }),
    ),
    openSource: vi.fn(),
  };
  await act(async () => {
    const close = mount(host, ctx);
    dispose = () => {
      close();
      host.remove();
    };
  });
  const ui = within(host);
  const input = ui.getByLabelText('검색어 또는 질문') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '포션' } });
  await act(async () => {
    fireEvent.click(ui.getByText('로컬 검색'));
  });
  fireEvent.click(ui.getByText(/문단으로 질문/));
  expect(ctx.generate).not.toHaveBeenCalled();
  return { ui, input, ctx };
}
it('동의 후에만 답변을 요청하고 검증된 버전과 문단을 연다', async () => {
  const { ui, ctx } = await setup();
  await act(async () => {
    fireEvent.click(ui.getByText('동의하고 질문'));
  });
  expect(ctx.generate).toHaveBeenCalledOnce();
  expect(ui.getByText('50골드입니다.')).toBeTruthy();
  await act(async () => {
    fireEvent.click(ui.getAllByText(/DOC-1 v1/)[0]);
  });
  expect(ctx.openSource).toHaveBeenCalledWith({ docId: '1', revision: '1', blockId: 'p1' });
});
it('전송 전 권한 회수 시 요청과 결과, 기록을 제거한다', async () => {
  const { ui, input, ctx } = await setup();
  state.active = false;
  await act(async () => {
    fireEvent.click(ui.getByText('동의하고 질문'));
  });
  expect(ctx.generate).not.toHaveBeenCalled();
  expect(input.value).toBe('');
  expect(ui.queryByText('포션')).toBeNull();
  expect(ui.queryByText(/DOC-1/)).toBeNull();
});
it('531 MB 모델은 사용자가 선택할 때만 받고 취소와 오류 뒤에도 키워드 검색이 남는다', async () => {
  native.mockClear();
  const { ui } = await setup();
  fireEvent.click(ui.getByText('취소'));
  expect(native).not.toHaveBeenCalledWith('studio_search_model', { install: true });
  let resolve!: (value: boolean) => void;
  native.mockImplementationOnce(
    () =>
      new Promise<boolean>((finish) => {
        resolve = finish;
      }),
  );
  fireEvent.click(ui.getByText(/531 MB/));
  await waitFor(() => expect(native).toHaveBeenCalledWith('studio_search_model', { install: true }));
  fireEvent.click(ui.getByText('취소'));
  expect(native).toHaveBeenCalledWith('studio_search_cancel');
  await act(async () => resolve(true));
  expect(ui.getByText(/의미 모델 미사용/)).toBeTruthy();
  native.mockRejectedValueOnce(Error('synthetic'));
  fireEvent.click(ui.getByText(/531 MB/));
  expect(await ui.findByText(/키워드 검색은 가능합니다/)).toBeTruthy();
  await act(async () => fireEvent.click(ui.getByText('로컬 검색')));
  expect(ui.getAllByText(/DOC-1 v1/).length).toBeGreaterThan(0);
});
it('빌드별로 기록을 분리하고 로그아웃하면 모두 비운다', async () => {
  const { ui } = await setup();
  fireEvent.click(ui.getByText('취소'));
  const picker = ui.getByLabelText('검색 범위');
  fireEvent.change(picker, { target: { value: '7' } });
  expect(ui.queryByText('포션')).toBeNull();
  fireEvent.change(picker, { target: { value: '0' } });
  expect(ui.getByText('포션')).toBeTruthy();
  act(() => state.auth('SIGNED_OUT'));
  await waitFor(() => expect(ui.queryByText('포션')).toBeNull());
});
it('한 기획서의 확정본만 골라 로컬 질문하고 원문을 연다', async () => {
  const { ui, input, ctx } = await setup();
  fireEvent.click(ui.getByText('취소'));
  fireEvent.change(ui.getByLabelText('질문할 팀 기획서'), { target: { value: '1' } });
  fireEvent.change(input, { target: { value: '포션' } });
  await act(async () => fireEvent.click(ui.getByText('이 기획서에 질문')));
  expect(ctx.generate).not.toHaveBeenCalled();
  ctx.aiTarget = '로컬 AI (Hugging Face)';
  await act(async () => fireEvent.click(ui.getByText('이 기획서에 질문')));
  expect(ctx.generate).toHaveBeenCalledOnce();
  expect(ui.getByText('50골드입니다.')).toBeTruthy();
  await act(async () => fireEvent.click(ui.getAllByText(/DOC-1 v1/)[0]));
  expect(ctx.openSource).toHaveBeenCalledWith({ docId: '1', revision: '1', blockId: 'p1' });
});

it('선택 문서의 외부 질문은 동의 뒤에도 원본 리비전을 유지한다', async () => {
  const { ui, input, ctx } = await setup();
  fireEvent.click(ui.getByText('취소'));
  fireEvent.change(ui.getByLabelText('질문할 팀 기획서'), { target: { value: '1' } });
  fireEvent.change(input, { target: { value: '포션' } });
  await act(async () => fireEvent.click(ui.getByText('이 기획서에 질문')));
  expect(ctx.generate).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(ui.getByText('동의하고 질문')));
  expect(ctx.generate).toHaveBeenCalledWith(
    expect.objectContaining({ target: { id: 1, title: '상점', base: 3 } }),
  );
});
