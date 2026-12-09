// v0.4.0 #4 빠른 버그 신고 단축키, #12 오프라인 미리 받기 버튼
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: 'u1' }, offline: false, canParticipate: true }) }));
import { DEFAULT_INPUT_PREFS, keyConflict } from '../lib/inputPrefs';
import { quickBugCombo } from './QuickBug';
import { OfflinePrefetchCard } from './OfflinePrefetchCard';

afterEach(() => { cleanup(); localStorage.clear(); });

describe('빠른 버그 신고 단축키', () => {
  it('기본은 Ctrl+Alt+N이고 끄면 등록하지 않는다', () => {
    expect(quickBugCombo(DEFAULT_INPUT_PREFS)).toBe('Ctrl+Alt+N');
    expect(quickBugCombo({ ...DEFAULT_INPUT_PREFS, keysEnabled: { ...DEFAULT_INPUT_PREFS.keysEnabled, quickBug: false } })).toBeNull();
  });
  it('전역 단축키는 Ctrl 또는 Alt가 있어야 하고 다른 동작과 겹치면 안 된다', () => {
    expect(keyConflict(DEFAULT_INPUT_PREFS, 'quickBug', 'F9')).toMatch(/Ctrl 또는 Alt/);
    expect(keyConflict(DEFAULT_INPUT_PREFS, 'quickBug', 'Ctrl+K')).toMatch(/이미/);
    expect(keyConflict(DEFAULT_INPUT_PREFS, 'quickBug', 'Ctrl+Alt+B')).toBeNull();
  });
});

describe('오프라인 미리 받기', () => {
  it('받은 개수를 알려 주고 받은 시각을 남긴다', async () => {
    const prefetch = vi.fn(async (_qc: unknown, progress?: (d: number, t: number) => void) => { progress?.(1, 3); return { items: [1], documents: [2], revisions: [3] }; });
    render(<QueryClientProvider client={new QueryClient()}><OfflinePrefetchCard prefetch={prefetch as never} /></QueryClientProvider>);
    expect(screen.getByRole('status').textContent).toContain('아직 받은 적이 없습니다');
    fireEvent.click(screen.getByRole('button', { name: '현재 빌드 미리 받기' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('항목 1개, 기획서 1개, 리비전 1개'));
    expect(localStorage.getItem('pt:offline-prefetch:u1')).toBeTruthy();
  });
});
