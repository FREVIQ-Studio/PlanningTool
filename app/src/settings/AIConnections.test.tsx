import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { it, vi, expect, afterEach } from 'vitest';
import { AIConnections } from './AIConnections';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ profile: { id: 'fixture', status: 'active', role: 'viewer' }, session: {} }),
}));
vi.mock('../lib/native', () => ({ openExternal: vi.fn() }));
vi.mock('../lib/api', () => ({ rpc: vi.fn() }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  invoke.mockReset();
});

it('keeps a local choice and stores only the selected remote model', async () => {
  const prefix = 'folio.studio.1.fixture.provider';
  localStorage.setItem(prefix, 'local');
  localStorage.setItem('studio.gguf', 'fixture-gguf');
  invoke.mockImplementation(async (_, args) =>
    args.action === 'login'
      ? { installed: true, connected: true, models: ['claude-first', 'claude-second'] }
      : { installed: args.provider !== 'codex', connected: false },
  );
  render(<AIConnections />);
  expect(await screen.findByText('설치 안내')).toBeTruthy();
  expect(screen.getByDisplayValue('로컬 AI (Hugging Face)')).toBeTruthy();
  const input = screen.getByLabelText('Anthropic · Claude API 키') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'synthetic-input' } });
  fireEvent.click(screen.getAllByText('키로 로그인')[0]);
  expect(input.value).toBe('');
  await screen.findByText(/개인 API 키 저장됨/);
  expect(JSON.stringify(localStorage)).not.toContain('synthetic-input');
  fireEvent.change(screen.getByLabelText('Anthropic · Claude 모델'), { target: { value: 'claude-second' } });
  expect(localStorage.getItem(prefix + '.claude')).toBe('claude-second');
  fireEvent.click(screen.getByText('로그아웃 · 키 삭제'));
  await waitFor(() => expect(localStorage.getItem(prefix + '.claude')).toBeNull());
  expect(localStorage.getItem(prefix)).toBe('local');
  expect(localStorage.getItem('studio.gguf')).toBe('fixture-gguf');
});
