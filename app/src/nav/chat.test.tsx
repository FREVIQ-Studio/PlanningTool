// 메신저 알림을 끄면(0.6.2) 작업 표시줄 배지에서 메신저 몫을 뺀다
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const badge = vi.fn();
vi.mock('../lib/notificationReads', () => ({ useUnreadBadge: (n: number | undefined) => badge(n) }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: 'u1' } }) }));
vi.mock('../v3/desktopNotify', () => ({ showDesktopToast: vi.fn(async () => {}) }));
vi.mock('../chat/ChatProvider', async () => {
  const { emptyData } = await import('../chat/store');
  return { useChatBadge: () => 3, useChatData: () => emptyData() };
});

import { ChatShellEffects } from './chat';
import { setChatNotify } from '../chat/notifyPrefs';

afterEach(() => { cleanup(); localStorage.clear(); badge.mockClear(); });

describe('작업 표시줄 배지와 메신저 알림 끄기', () => {
  it('켜져 있으면 기존 알림 + 메신저, 끄면 기존 알림만', () => {
    render(<ChatShellEffects unread={2} />);
    expect(badge).toHaveBeenLastCalledWith(5);
    act(() => setChatNotify('u1', false));
    expect(badge).toHaveBeenLastCalledWith(2);
    act(() => setChatNotify('u1', true));
    expect(badge).toHaveBeenLastCalledWith(5);
  });
});
