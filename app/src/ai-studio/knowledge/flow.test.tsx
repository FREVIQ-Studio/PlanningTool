import { it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { save } from './data';
import { mount } from './index';
const h = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn() }));
vi.mock('../../lib/api', () => ({ rpc: h.rpc, select: h.read }));
let stop: () => void;
afterEach(() => {
  act(() => stop());
  document.body.replaceChildren();
  vi.resetAllMocks();
});
it('전송 전에 대상을 표시하고 취소 후 늦은 응답을 무시', async () => {
  const ctx = await open();
  let finish!: (response: string) => void;
  ctx.generate.mockReturnValue(
    new Promise<string>((resolve) => {
      finish = resolve;
    }),
  );
  await click(/AI 추출/);
  expect(screen.getByText(/가상 모델/)).toBeTruthy();
  expect(ctx.generate).not.toHaveBeenCalled();
  await click(/전송에 동의/);
  const request = ctx.generate.mock.calls[0][0];
  expect(request.task).toBe('knowledge.extract');
  expect(request.prompt).toContain('120');
  expect(request.prompt).not.toContain('90');
  await click(/취소/);
  expect(request.signal.aborted).toBe(true);
  await act(async () => finish('[]'));
  expect(ctx.notify).not.toHaveBeenCalled();
});
it('팀 저장 충돌은 다시 쓰지 않고 원래 기준 리비전을 유지', async () => {
  await open();
  h.rpc.mockRejectedValueOnce(Error('stale_base'));
  const base = { id: 3, rev: 5, title: '위키', content: '이전' };
  await expect(save('변경', base)).rejects.toThrow(/stale_base/);
  expect(h.rpc).toHaveBeenLastCalledWith(
    'save_document',
    expect.objectContaining({ p_base_rev_no: 5, p_id: 3 }),
  );
  expect(h.rpc).toHaveBeenCalledTimes(2);
  expect(base.rev).toBe(5);
});
async function open(role = 'editor') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const ctx = { providerLabel: '가상 모델', notify: vi.fn(), generate: vi.fn(), openSource: vi.fn() };
  h.rpc.mockResolvedValueOnce([{ role, status: 'active' }]);
  h.read
    .mockResolvedValueOnce([
      { id: 1, head_rev_no: 2, title: '인물' },
      { id: 2, head_rev_no: 1, title: '장비' },
    ])
    .mockResolvedValueOnce({ content: '# NPC: 다온\n체력: 120', title: '인물' })
    .mockResolvedValueOnce({ content: '# NPC: 다온\n체력: 90', title: '장비' })
    .mockResolvedValueOnce([
      { id: 4, document_id: 2, build_id: 9, build_name: '여름', title: '옷', pinned_version_no: 3 },
    ])
    .mockResolvedValueOnce([{ id: 5, item_id: 4, title: '점검' }]);
  await act(async () => {
    stop = mount(host, ctx);
  });
  for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
  await click(/로컬 분석/);
  return ctx;
}
async function click(name: RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}
it('문서 조회부터 빌드, 이슈, 출처, AI 취소, 초안 승인까지', async () => {
  const ctx = await open();
  expect(screen.getByText(/여름/).getAttribute('href')).toBe('#/builds/9');
  expect(screen.getByText(/점검/).getAttribute('href')).toBe('#/issues/5');
  await click(/DOC-1 · r2 · L2/);
  expect(ctx.openSource).toHaveBeenCalledWith({ docId: '1', revision: '2', blockId: 'L2' });
  await click(/AI 추출/);
  await click(/취소/);
  expect(ctx.generate).not.toHaveBeenCalled();
  await click(/제안 검토/);
  await click(/검토한 내용 반영/);
  await click(/충돌 1/);
  await click(/이슈 전환/);
  expect(h.rpc).toHaveBeenCalledTimes(1);
  h.rpc.mockResolvedValueOnce(73);
  await click(/이슈 생성 승인/);
  expect(h.rpc).toHaveBeenLastCalledWith('create_issue', {
    p: expect.objectContaining({ description: expect.stringContaining('DOC-2 r1 L2') }),
  });
  await click(/팀 저장/);
  h.read.mockResolvedValueOnce([]);
  h.rpc.mockResolvedValueOnce(88);
  await click(/초안 저장 승인/);
  expect(h.rpc).toHaveBeenLastCalledWith(
    'create_document',
    expect.objectContaining({ p_content: expect.stringContaining('"issue":73') }),
  );
});
it('뷰어는 서버 쓰기 불가, 비교는 가능', async () => {
  await open('viewer');
  await click(/충돌 1/);
  expect((screen.getByText('이슈 전환 검토') as HTMLButtonElement).disabled).toBe(true);
  await click(/변경 영향/);
  h.read.mockResolvedValueOnce({ content: '# NPC: 다온\n체력: 100', title: '인물' });
  await click(/영향 분석/);
  expect(screen.getByText(/참조 문단 2곳/)).toBeTruthy();
  expect(h.rpc).toHaveBeenCalledTimes(1);
});
