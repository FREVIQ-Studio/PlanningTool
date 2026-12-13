import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { it, vi, expect, afterEach } from 'vitest';
import { AIConnections } from './AIConnections';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ profile: { id: 'fixture', status: 'active', role: 'viewer' }, session: {} }),
}));
vi.mock('../lib/native', () => ({ isTauri: true, openExternal: vi.fn() }));
vi.mock('../ai-studio/core/SourcePane', () => ({ useSourceText: () => undefined }));
vi.mock('../lib/api', () => ({ rpc: vi.fn() }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  invoke.mockReset();
});

it('keeps local settings and runs only the official login command', async () => {
  const prefix = 'folio.studio.1.fixture.provider';
  localStorage.setItem(prefix, 'local');
  localStorage.setItem('studio.gguf', 'fixture-gguf');
  invoke.mockImplementation(async (_, args) =>
    args.action === 'login'
      ? { installed: true, connected: true, account: 'fixture@example.invalid' }
      : { installed: args.provider !== 'codex', connected: false },
  );
  render(<AIConnections />);
  expect(await screen.findByText('설치 안내')).toBeTruthy();
  expect(screen.getByDisplayValue('로컬 AI (Hugging Face)')).toBeTruthy();
  fireEvent.click(screen.getAllByText('로그인')[0]);
  await screen.findByText(/fixture@example.invalid/);
  expect(invoke).toHaveBeenCalledWith(
    'studio_check',
    expect.objectContaining({ action: 'login', provider: 'claude' }),
  );
  expect(JSON.stringify(localStorage)).not.toContain('fixture@example.invalid');
  expect(localStorage.getItem(prefix)).toBe('local');
  expect(localStorage.getItem('studio.gguf')).toBe('fixture-gguf');
});
