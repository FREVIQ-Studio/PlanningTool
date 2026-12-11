// 메신저 화면 조각 렌더 시험: 본문 서식의 링크 처리, 채널 패널 배지
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatText } from './ChatText';
import { ChannelPanel } from './ChannelPanel';
import { applySync, emptyData } from './store';
import type { ChatController } from './controller';

vi.mock('../lib/native', async (orig) => ({ ...(await orig<typeof import('../lib/native')>()), openExternal: vi.fn(), isTauri: false }));
afterEach(cleanup);

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-11T05:00:00.000Z';

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname}</output>;
}

describe('ChatText', () => {
  it('공유 코드는 앱 안에서 이동하고, 공유 코드가 아닌 planningtool:// 은 글자로 둔다. https는 앱 밖으로', async () => {
    const { openExternal } = await import('../lib/native');
    render(<MemoryRouter><ChatText body={'DOC-12@v3 봐 주세요 planningtool://cli-login/x [문서](https://example.com/a)'} /><Where /></MemoryRouter>);
    fireEvent.click(screen.getByText('DOC-12@v3'));
    expect(screen.getByTestId('where').textContent).toBe('/docs/12/v/3');
    expect(screen.queryByRole('link', { name: /cli-login/ })).toBeNull();
    expect(document.body.textContent).toContain('planningtool://cli-login/x');
    fireEvent.click(screen.getByRole('link', { name: '문서' }));
    expect(openExternal).toHaveBeenCalledWith('https://example.com/a');
  });

  it('HTML을 넣지 않는다', () => {
    const { container } = render(<MemoryRouter><ChatText body={'<img src=x onerror=alert(1)> **굵게**'} /></MemoryRouter>);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('굵게');
  });
});

describe('ChannelPanel', () => {
  it('채널 멘션 수와 DM 안 읽은 수를 배지로, 안 읽은 채널은 굵게', () => {
    const me = { role: 'member' as const, joined_at: TS, last_read_seq: 1, notify_level: 'all' as const, muted: false, starred: false };
    const base = { topic: '', created_by: ME, created_at: TS, archived_at: null, is_default: false, last_seq: 5, member_count: 2, invite: null };
    const data = applySync(emptyData(), {
      epoch: 'ep1', sync_event_id: 1,
      me: { id: ME, display_name: '나', role: 'editor', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false },
      users: [{ id: BOB, display_name: '밥', role: 'viewer', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false }],
      channels: [
        { ...base, id: 1, kind: 'public', name: '일반', dm_user_ids: [], mode: 'chat', voice_user_ids: [], me: { ...me, unread_count: 4, mention_count: 2 } },
        { ...base, id: 2, kind: 'dm', name: null, dm_user_ids: [ME, BOB], mode: 'chat', voice_user_ids: [], me: { ...me, unread_count: 3, mention_count: 0 } },
      ],
      prefs: { enabled: true, dm: true, mention: true, thread_reply: true },
      online_user_ids: [BOB],
    });
    const view = (d: typeof data) => <MemoryRouter initialEntries={['/chat/c/1']}><Routes><Route path="*" element={<ChannelPanel ctl={{} as ChatController} data={d} canCreate={false} />} /></Routes></MemoryRouter>;
    const { rerender } = render(view({ ...data, status: { state: 'live' } }));
    // 잘 붙어 있을 때는 '연결됨'을 보이지 않는다(0.7.2). 끊기면 보인다
    expect(screen.queryByRole('status')).toBeNull();
    rerender(view({ ...data, status: { state: 'reconnecting' } }));
    expect(screen.getByRole('status').textContent).toContain('다시 연결하는 중');
    expect(screen.getByLabelText('멘션 2개').textContent).toBe('2');
    expect(screen.getByLabelText('안 읽은 메시지 3개').textContent).toBe('3');
    expect(screen.getByText('일반').closest('a')?.className).toContain('chat-ch-unread');
    expect(screen.getByText('밥').closest('a')?.querySelector('.chat-presence.on')).not.toBeNull();
    expect(screen.queryByLabelText('채널 만들기')).toBeNull();
  });
});
