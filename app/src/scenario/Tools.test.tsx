import { Conversations } from '../ai-studio/core/conversations';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { it, vi, expect, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router';
import Tools from './Tools';
import { newBook } from './model';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../lib/project', () => ({ projectUrl: undefined }));
vi.mock('@tauri-apps/api/core', () => ({ Channel: class {}, invoke, isTauri: () => true }));
vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ profile: { id: 'fixture', status: 'active', role: 'viewer' }, session: {} }),
}));
vi.mock('../lib/api', () => ({ rpc: async () => [{ id: 'fixture', status: 'active', role: 'viewer' }] }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('uses the shared default only after showing the question and manuscript excerpt', async () => {
  const prefix = 'folio.studio.1.fixture.provider';
  localStorage.setItem(prefix, 'gemini');
  const book = newBook(),
    chapter = book.chapters[0],
    scene = chapter.scenes[0];
  scene.body = '가게 앞에 우산이 남았다.';
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  invoke
    .mockImplementationOnce((_, args) => {
      args.events.onmessage({
        kind: 'propose',
        request: 'p',
        text: JSON.stringify({ answer: '우산입니다.', quote: '우산이 남았다' }),
      });
      return new Promise(() => {});
    })
    .mockResolvedValue(undefined);
  render(
    <MemoryRouter>
      <Conversations />
      <Tools
        book={book}
        chapter={chapter}
        scene={scene}
        dirty
        locked={false}
        jump={vi.fn()}
        update={vi.fn()}
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('검색 · AI'));
  fireEvent.change(screen.getByLabelText('원문 검색'), { target: { value: '무엇이 남았나요?' } });
  const button = screen.getByText('전송 내용 확인') as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  expect(screen.getByText(/가게 앞에 우산이 남았다.*무엇이 남았나요/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('이 대화에서 팀 기획서를 찾아 읽게 하기'));
  fireEvent.click(screen.getByText('이번만 동의하고 전송'));
  await screen.findByText('우산입니다.');
  expect(invoke).toHaveBeenCalledWith(
    'studio_generate',
    expect.objectContaining({ provider: 'gemini', consent: true, readTeam: true }),
  );
});
