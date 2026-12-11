// 0.6.2 메신저: Enter 보내기(한글 조합 안전), 채널 오른쪽 클릭 메뉴, 메신저 알림 전체 켜기·끄기, 채널 링크(CHAT-<id>).
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.fn();
const ask = vi.fn(async () => true);
vi.mock('../components/ui', () => ({ useToast: () => toast, useAsk: () => ask }));
vi.mock('../lib/native', async (orig) => ({ ...(await orig<typeof import('../lib/native')>()), openExternal: vi.fn(), isTauri: false }));

import { Composer } from '../v055/Composer';
import { ChannelPanel } from './ChannelPanel';
import { canManageChannel, placeAtPoint } from './ChannelMenu';
import { suppressWebviewMenu } from './ChatPage';
import { dueUnmutes, readChatNotify, readMuteUntil, setChatNotify, setMuteUntil, TOASTS_KEY } from './notifyPrefs';
import { applySync, emptyData, type ChatData } from './store';
import type { ChatController } from './controller';
import { parseShareCode, shareCode, shareText, targetPath, extractShareCodes } from '../lib/shareCode';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-11T05:00:00.000Z';

beforeEach(() => { localStorage.clear(); toast.mockClear(); ask.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

// ── Enter 보내기 ──────────────────────────────────────
describe('메신저 입력창: Enter 보내기, Shift+Enter 줄바꿈 (한글 조합 안전)', () => {
  function Harness({ onSubmit, ime = true }: { onSubmit: (v: string) => void; ime?: boolean }) {
    const [v, setV] = useState('');
    const [picked, setPicked] = useState<Record<string, string>>({});
    return <Composer label="메시지" value={v} onChange={setV} members={[{ id: BOB, display_name: '밥' }]} picked={picked}
      onPick={setPicked} placeholder="메시지" onSubmit={() => { onSubmit(v); setV(''); }} imeEnterSends={ime} />;
  }
  const box = () => screen.getByRole('combobox', { name: '메시지' }) as HTMLTextAreaElement;

  it('Enter는 보내고 Shift+Enter는 줄을 바꾼다(기본 동작을 막지 않는다)', () => {
    const sent = vi.fn();
    render(<Harness onSubmit={sent} />);
    fireEvent.change(box(), { target: { value: '첫 줄' } });
    expect(fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })).toBe(true);
    expect(sent).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(false);
    expect(sent).toHaveBeenCalledWith('첫 줄');
  });

  it('한글 조합 중 Enter는 바로 보내지 않고, 조합이 끝나며 따라오는 Enter에 한 번만 보낸다(줄바꿈 없음)', () => {
    const sent = vi.fn();
    render(<Harness onSubmit={sent} />);
    fireEvent.compositionStart(box());
    fireEvent.change(box(), { target: { value: '안녕하세요' } });
    // 조합 중 Enter(keyCode 229): 조합 확정이 기본 동작이므로 막지 않고 보내지도 않는다
    expect(fireEvent.keyDown(box(), { key: 'Enter', isComposing: true, keyCode: 229 })).toBe(true);
    expect(sent).not.toHaveBeenCalled();
    fireEvent.compositionEnd(box());
    // WebView2가 보내는 뒤따르는 Enter: 줄바꿈을 막고 확정된 글자 전체를 보낸다
    expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(false);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith('안녕하세요');
  });

  it('뒤따르는 Enter가 없는 환경에서도 조합이 끝난 뒤 한 번 보낸다', () => {
    vi.useFakeTimers();
    const sent = vi.fn();
    render(<Harness onSubmit={sent} />);
    fireEvent.compositionStart(box());
    fireEvent.change(box(), { target: { value: '마지막 글자' } });
    fireEvent.keyDown(box(), { key: 'Process', code: 'Enter', isComposing: true, keyCode: 229 });
    fireEvent.compositionEnd(box());
    expect(sent).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(100); });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith('마지막 글자');
    // 보낸 직후 늦게 온 Enter는 빈 입력창에 줄을 넣지 않는다
    expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(false);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('조합 중 Shift+Enter는 보내지 않는다', () => {
    vi.useFakeTimers();
    const sent = vi.fn();
    render(<Harness onSubmit={sent} />);
    fireEvent.compositionStart(box());
    fireEvent.change(box(), { target: { value: '한' } });
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true, isComposing: true, keyCode: 229 });
    fireEvent.compositionEnd(box());
    act(() => { vi.advanceTimersByTime(200); });
    expect(sent).not.toHaveBeenCalled();
  });

  it('멘션 목록이 열려 있으면 Enter는 사람을 고르고 보내지 않는다', () => {
    const sent = vi.fn();
    render(<Harness onSubmit={sent} />);
    fireEvent.change(box(), { target: { value: '@밥', selectionStart: 2 } });
    expect(screen.getByRole('listbox', { name: '멘션할 팀원' })).toBeTruthy();
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(sent).not.toHaveBeenCalled();
    expect(box().value).toBe('@밥 ');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(sent).toHaveBeenCalledWith('@밥 ');
  });

  it('다른 화면(imeEnterSends 없음)은 예전 그대로: 조합 직후 따라오는 Enter를 무시한다', () => {
    const sent = vi.fn();
    render(<Harness onSubmit={sent} ime={false} />);
    fireEvent.compositionStart(box());
    fireEvent.change(box(), { target: { value: '댓글' } });
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true, keyCode: 229 });
    fireEvent.compositionEnd(box());
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(sent).not.toHaveBeenCalled();
  });
});

// ── 채널 메뉴 ─────────────────────────────────────────
const member = (o: Record<string, unknown> = {}) => ({ role: 'member' as const, joined_at: TS, last_read_seq: 1, notify_level: 'all' as const, muted: false, starred: false, unread_count: 0, mention_count: 0, ...o });
const base = { topic: '', created_by: ME, created_at: TS, archived_at: null, is_default: false, last_seq: 5, member_count: 2 };
function makeData(meRole: 'editor' | 'admin' = 'editor', ch: Record<string, unknown> = {}): ChatData {
  return applySync(emptyData(), {
    epoch: 'ep1', sync_event_id: 1,
    me: { id: ME, display_name: '나', role: meRole, status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false },
    users: [{ id: BOB, display_name: '밥', role: 'viewer', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false }],
    channels: [
      { ...base, id: 1, kind: 'public', name: '일반', dm_user_ids: [], is_default: true, me: member({ unread_count: 2 }) },
      { ...base, id: 3, kind: 'public', name: '전투', dm_user_ids: [], me: member(ch) },
      { ...base, id: 2, kind: 'dm', name: null, dm_user_ids: [ME, BOB], me: member() },
    ],
    prefs: { enabled: true, dm: true, mention: true, thread_reply: true },
    online_user_ids: [],
  } as never);
}
function fakeCtl() {
  return {
    setChannelPrefs: vi.fn(async () => {}), markRead: vi.fn(async () => {}), leave: vi.fn(async () => {}),
    archive: vi.fn(async () => ({})), updateChannel: vi.fn(async () => ({})),
  };
}
function renderPanel(data: ChatData, ctl = fakeCtl()) {
  render(<MemoryRouter initialEntries={['/chat/c/1']}><Routes><Route path="*" element={<ChannelPanel ctl={ctl as unknown as ChatController} data={data} canCreate uid={ME} />} /></Routes></MemoryRouter>);
  return ctl;
}
const rightClick = (name: string) => fireEvent.contextMenu(screen.getByText(name).closest('a')!, { clientX: 40, clientY: 50 });

describe('채널·DM 오른쪽 클릭 메뉴', () => {
  it('WebView 기본 메뉴 대신 메신저 메뉴를 연다', () => {
    renderPanel(makeData());
    expect(rightClick('전투')).toBe(false);
    const menu = screen.getByRole('menu', { name: '#전투 메뉴' });
    const labels = [...menu.querySelectorAll(':scope > [role="menuitem"], :scope > .chat-cm-parent > [role="menuitem"]')].map((b) => b.textContent);
    expect(labels).toEqual(['읽음으로 표시', '채널 알림 끄기', '알림 받기', '즐겨찾기에 추가', '채널 링크 복사', '위로 이동', '아래로 이동', '채널 나가기']);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('1시간 음소거: 서버에 음소거를 켜고 이 PC에 기한을 둔다', async () => {
    const now = Date.parse('2026-12-11T06:00:00Z');
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const ctl = renderPanel(makeData());
    rightClick('전투');
    fireEvent.click(screen.getByRole('menuitem', { name: '채널 알림 끄기' }));
    const sub = screen.getByRole('menu', { name: '채널 알림 끄기' });
    expect([...sub.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual(['15분', '1시간', '8시간', '24시간', '다시 켤 때까지']);
    fireEvent.click(screen.getByRole('menuitem', { name: '1시간' }));
    await waitFor(() => expect(readMuteUntil(ME)[3]).toBe(now + 3_600_000));
    expect(ctl.setChannelPrefs).toHaveBeenCalledWith(3, { muted: true });
  });

  it('"다시 켤 때까지"는 기한을 두지 않고, 음소거된 채널은 "알림 켜기"로 푼다', async () => {
    setMuteUntil(ME, 3, Date.now() + 1000);
    const ctl = renderPanel(makeData('editor', { muted: true }));
    rightClick('전투');
    fireEvent.click(screen.getByRole('menuitem', { name: /알림 켜기/ }));
    await waitFor(() => expect(readMuteUntil(ME)[3]).toBeUndefined());
    expect(ctl.setChannelPrefs).toHaveBeenCalledWith(3, { muted: false });
  });

  it('알림 받기 수준(모든 메시지·멘션만·받지 않음)', async () => {
    const ctl = renderPanel(makeData());
    rightClick('전투');
    fireEvent.click(screen.getByRole('menuitem', { name: '알림 받기' }));
    expect(screen.getByRole('menuitemradio', { name: '모든 메시지' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: '멘션만' }));
    await waitFor(() => expect(ctl.setChannelPrefs).toHaveBeenCalledWith(3, { notify_level: 'mentions' }));
  });

  it('읽음으로 표시, 링크 복사(CHAT-<id>)', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const ctl = renderPanel(makeData());
    rightClick('일반');
    fireEvent.click(screen.getByRole('menuitem', { name: '읽음으로 표시' }));
    await waitFor(() => expect(ctl.markRead).toHaveBeenCalledWith(1, 5));
    rightClick('일반');
    // 기본 채널은 나갈 수 없다
    expect(screen.queryByRole('menuitem', { name: '채널 나가기' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: '채널 링크 복사' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('[Folio] #일반 — CHAT-1  planningtool://open/CHAT-1'));
  });

  it('채널 설정·보관은 채널 소유자나 관리자에게만, DM에는 나가기·설정이 없다', async () => {
    const ctl = renderPanel(makeData('editor', { role: 'owner' }));
    rightClick('전투');
    expect(screen.getByRole('menuitem', { name: '채널 설정 (이름·주제)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '채널 보관' }));
    await waitFor(() => expect(ctl.archive).toHaveBeenCalledWith(3));
    expect(ask).toHaveBeenCalled();
    cleanup();

    renderPanel(makeData('editor'));
    rightClick('밥');
    const labels = [...screen.getByRole('menu', { name: '밥 메뉴' }).querySelectorAll(':scope > [role="menuitem"], :scope > .chat-cm-parent > [role="menuitem"]')].map((b) => b.textContent);
    expect(labels).toEqual(['읽음으로 표시', '대화 알림 끄기', '알림 받기', '즐겨찾기에 추가', '대화 링크 복사']);
  });

  it('채널 설정 창에서 이름·주제를 바꾼다', async () => {
    const ctl = renderPanel(makeData('admin'));
    rightClick('전투');
    fireEvent.click(screen.getByRole('menuitem', { name: '채널 설정 (이름·주제)' }));
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '전투-기획' } });
    fireEvent.change(screen.getByLabelText('주제'), { target: { value: '전투 공식' } });
    fireEvent.click(screen.getByRole('button', { name: '저장', hidden: true }));
    await waitFor(() => expect(ctl.updateChannel).toHaveBeenCalledWith(3, { name: '전투-기획', topic: '전투 공식' }));
  });

  it('권한 판단과 메뉴 자리', () => {
    const d = makeData('editor');
    expect(canManageChannel(d.channels[3], d)).toBe(false);
    expect(canManageChannel(d.channels[2], makeData('admin'))).toBe(false);
    expect(canManageChannel(makeData('admin').channels[3], makeData('admin'))).toBe(true);
    expect(placeAtPoint(990, 690, { width: 220, height: 300 }, { width: 1000, height: 700 })).toEqual({ left: 1000 - 8 - 220, top: 700 - 8 - 300 });
    expect(placeAtPoint(40, 50, { width: 220, height: 300 }, { width: 1000, height: 700 })).toEqual({ left: 40, top: 50 });
  });

  it('메신저 안에서는 WebView 기본 메뉴를 막되, 입력칸과 고른 글자는 그대로 둔다', () => {
    const prevent = vi.fn();
    const div = document.createElement('div');
    suppressWebviewMenu({ target: div, preventDefault: prevent });
    expect(prevent).toHaveBeenCalledTimes(1);
    const input = document.createElement('textarea');
    suppressWebviewMenu({ target: input, preventDefault: prevent });
    expect(prevent).toHaveBeenCalledTimes(1);
  });
});

// ── 알림 전체 켜기·끄기, 음소거 기한 ─────────────────────
describe('메신저 알림 전체 켜기·끄기 (이 PC·사용자별)', () => {
  it('메신저 화면 위쪽 단추로 끄고 켠다. 사용자별로 저장한다', () => {
    renderPanel(makeData());
    const btn = screen.getByRole('button', { name: '알림 켜짐' });
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: '알림 꺼짐' }).getAttribute('aria-pressed')).toBe('true');
    expect(readChatNotify(ME)).toBe(false);
    expect(readChatNotify(BOB)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '알림 꺼짐' }));
    expect(readChatNotify(ME)).toBe(true);
  });
  it('0.6.1까지의 PC 전체 값을 기본으로 따른다', () => {
    localStorage.setItem(TOASTS_KEY, '0');
    expect(readChatNotify(ME)).toBe(false);
    setChatNotify(ME, true);
    expect(readChatNotify(ME)).toBe(true);
  });
  it('기한이 지난 음소거만 풀 대상으로 고르고, 이미 풀린 채널의 기한은 지운다', () => {
    const d = makeData('editor', { muted: true });
    setMuteUntil(ME, 3, 1000);
    setMuteUntil(ME, 1, 1000); // #일반은 음소거가 아니다
    expect(dueUnmutes(ME, 500, d.channels)).toEqual([]);
    expect(readMuteUntil(ME)[1]).toBeUndefined();
    expect(dueUnmutes(ME, 1000, d.channels)).toEqual([3]);
  });
});

describe('채널 링크 공유 코드 CHAT-<id>', () => {
  it('읽고 쓰고 경로로 바꾼다', () => {
    expect(parseShareCode('CHAT-12')).toEqual({ kind: 'chat', id: 12 });
    expect(parseShareCode('planningtool://open/CHAT-12')).toEqual({ kind: 'chat', id: 12 });
    expect(shareCode({ kind: 'chat', id: 12 })).toBe('CHAT-12');
    expect(targetPath({ kind: 'chat', id: 12 })).toBe('/chat/c/12');
    expect(shareText('#전투', { kind: 'chat', id: 12 })).toBe('[Folio] #전투 — CHAT-12  planningtool://open/CHAT-12');
    expect(extractShareCodes('여기 봐 CHAT-3 그리고 DOC-1').map((c) => c.code)).toEqual(['CHAT-3', 'DOC-1']);
  });
});
