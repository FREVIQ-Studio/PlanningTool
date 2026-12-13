// 자리 비움·방해 금지·한 줄 상태: 상태 계산, 저장소, 알림 막기, 전화 안내, 화면
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.fn();
const invoke = vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../components/ui', () => ({ useToast: () => toast, useAsk: () => vi.fn() }));

import type { ChatController } from './controller';
import { startCall, useDndGate } from './dnd';
import { DmHeadStatus, MyStatusRow, UserAvatar } from './StatusView';
import { dmPresence, dndOf, expiryAt, mergeStatuses, presenceOf, statusOf, untilText } from './presence';
import type { CallInfo, ChannelView, PresenceStatus } from './protocol';
import { applyEphemeral, applySync, ChatStore, emptyData, type SyncData } from './store';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const CAT = '33333333-3333-4333-8333-333333333333';
const st = (o: Partial<PresenceStatus> = {}): PresenceStatus => ({ user_id: BOB, mode: 'auto', text: '', expires_at: null, idle: false, ...o });
const user = (id: string, display_name: string) => ({ id, display_name, role: 'editor', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false });
const syncData = (o: Partial<SyncData> = {}) => ({
  epoch: 'e', sync_event_id: 1, me: user(ME, '나'), users: [user(ME, '나'), user(BOB, '밥')], channels: [], prefs: { enabled: true }, online_user_ids: [ME, BOB], ...o,
}) as unknown as SyncData;
const dm = (...ids: string[]) => ({ id: 5, kind: ids.length > 2 ? 'group_dm' : 'dm', dm_user_ids: ids }) as unknown as ChannelView;

function ctlWith(statuses: PresenceStatus[] | undefined) {
  const store = new ChatStore();
  store.update((d) => applySync(d, syncData({ user_statuses: statuses })));
  return { store, openDm: vi.fn(async () => ({ id: 5 })) } as unknown as ChatController & { openDm: ReturnType<typeof vi.fn> };
}

beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(undefined); toast.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('상태 계산', () => {
  it('옛 서버는 statuses가 없고, 전체·일부 프레임을 합친다', () => {
    let d = applySync(emptyData(), syncData());
    expect(d.statuses).toBeUndefined();
    expect(presenceOf(d, BOB)).toBe('online');
    d = applyEphemeral(d, { t: 'user.status', d: { full: true, statuses: [st({ mode: 'dnd', text: '집중' })] } });
    expect(presenceOf(d, BOB)).toBe('dnd');
    d = applyEphemeral(d, { t: 'user.status', d: { full: false, statuses: [st({ user_id: CAT, idle: true })] } });
    expect(Object.keys(d.statuses!)).toEqual([BOB, CAT]);
    d = applyEphemeral(d, { t: 'user.status', d: { full: false, statuses: [st()] } });
    expect(Object.keys(d.statuses!)).toEqual([CAT]);
    expect(mergeStatuses(d.statuses, { full: true, statuses: [] })).toEqual({});
  });
  it('접속하지 않았으면 오프라인, 만료되면 자동 자리 비움만 남는다', () => {
    const now = Date.parse('2026-12-13T05:00:00Z');
    const d = { ...emptyData(), me: user(ME, '나') as never, online: { [BOB]: true as const }, statuses: { [BOB]: st({ mode: 'dnd', text: '회의', expires_at: '2026-12-13T05:10:00Z', idle: true }), [CAT]: st({ user_id: CAT, mode: 'dnd' }) } };
    expect(presenceOf(d, BOB, now)).toBe('dnd');
    expect(presenceOf(d, BOB, now + 600_000)).toBe('away');
    expect(statusOf(d, BOB, now + 600_000)?.text).toBe('');
    expect(presenceOf(d, CAT, now)).toBe('offline');
    expect(dmPresence(d, dm(ME, BOB), now)).toEqual({ presence: 'dnd', text: '회의' });
    expect(dmPresence(d, dm(ME, BOB, CAT), now)).toEqual({ presence: 'online', text: '' });
  });
  it('만료 고르기와 글', () => {
    const now = new Date(2026, 11, 13, 14, 0).getTime();
    expect(Date.parse(expiryAt('1h', null, now)!)).toBe(now + 3_600_000);
    expect(expiryAt('none', 'x', now)).toBeNull();
    expect(expiryAt('keep', 'x', now)).toBe('x');
    expect(untilText(expiryAt('today', null, now), now)).toBe('오늘까지');
    expect(untilText(expiryAt('1h', null, now), now)).toBe('15:00까지');
    expect(untilText(new Date(2026, 11, 15, 9, 5).toISOString(), now)).toBe('12월 15일 09:05까지');
    expect(untilText(null)).toBe('');
  });
});

describe('방해 금지', () => {
  function Gate({ ctl }: { ctl: ChatController }) { return <p>{useDndGate(ctl) ? '막음' : '열림'}</p>; }
  it('내 상태를 Rust에 알리고, 시간이 되면 풀고, 떠날 때 푼다', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-13T05:00:00Z') });
    const until = Date.now() + 60_000;
    const ctl = ctlWith([st({ user_id: ME, mode: 'dnd', expires_at: new Date(until).toISOString() })]);
    const r = render(<Gate ctl={ctl} />);
    expect(screen.getByText('막음')).toBeTruthy();
    expect(invoke).toHaveBeenLastCalledWith('notify_set_dnd', { on: true, until });
    act(() => { vi.advanceTimersByTime(60_100); });
    expect(screen.getByText('열림')).toBeTruthy();
    expect(invoke).toHaveBeenLastCalledWith('notify_set_dnd', { on: false, until: null });
    act(() => ctl.store.update((d) => applyEphemeral(d, { t: 'user.status', d: { full: false, statuses: [st({ user_id: ME, mode: 'dnd' })] } })));
    expect(invoke).toHaveBeenLastCalledWith('notify_set_dnd', { on: true, until: null });
    r.unmount();
    expect(invoke).toHaveBeenLastCalledWith('notify_set_dnd', { on: false, until: null });
  });
  it('남의 방해 금지는 내 알림을 막지 않는다', () => {
    expect(dndOf(ctlWith([st({ mode: 'dnd' })]).store.get())).toEqual({ on: false, until: null });
  });
  it('걸 때 상대가 방해 금지면 묻고, 그래도 걸면 force로 다시 건다', async () => {
    const err = { kind: 'http', status: 409, message: '밥님이 방해 금지 중입니다.', details: { reason: 'callee_dnd' } };
    const call = { id: 'c' } as CallInfo;
    const request = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce({ call });
    const ask = vi.fn(async () => true);
    expect(await startCall(5, ask, vi.fn(), () => '밥', request)).toEqual({ call });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('밥님이 방해 금지 중입니다.') }));
    expect(request).toHaveBeenLastCalledWith('callStart', { params: { channel_id: 5 }, body: { force: true } });
    const no = vi.fn().mockRejectedValue(err);
    expect(await startCall(5, async () => false, vi.fn(), () => '밥', no)).toEqual({ call: null });
    expect(no).toHaveBeenCalledTimes(1);
    await expect(startCall(5, ask, vi.fn(), () => '', vi.fn().mockRejectedValue({ ...err, details: { reason: 'voice_unavailable' } }))).rejects.toBeTruthy();
  });
  it('그룹 통화는 걸리고, 벨이 울리지 않는 사람을 알린다', async () => {
    const note = vi.fn();
    await startCall(5, vi.fn(), note, () => '밥', vi.fn(async () => ({ call: { dnd_ids: [BOB] } as CallInfo })) as never);
    expect(note).toHaveBeenCalledWith('밥님은 방해 금지 중이라 벨이 울리지 않습니다.');
  });
});

describe('화면', () => {
  it('옛 서버에서는 내 상태 줄과 DM 머리 상태가 없다', () => {
    const ctl = ctlWith(undefined);
    const { container } = render(<><MyStatusRow ctl={ctl} /><DmHeadStatus data={ctl.store.get()} channel={dm(ME, BOB)} /></>);
    expect(container.innerHTML).toBe('');
  });
  it('상태 창에서 방해 금지와 글·만료를 저장하고 지운다', async () => {
    const ctl = ctlWith([]);
    invoke.mockImplementation(async (_c, a) => ({ status: { user_id: ME, idle: false, ...(a as { body: object }).body }, duplicate: false }));
    render(<MyStatusRow ctl={ctl} />);
    const row = screen.getByRole('button');
    expect(row.textContent).toBe('온라인');
    fireEvent.click(row);
    fireEvent.click(screen.getByLabelText(/방해 금지/));
    fireEvent.change(screen.getByLabelText(/한 줄 상태/), { target: { value: ' 14시까지 회의 ' } });
    fireEvent.change(screen.getByLabelText('지울 때'), { target: { value: 'none' } });
    fireEvent.click(screen.getByText('저장'));
    await waitFor(() => expect(row.textContent).toBe('방해 금지14시까지 회의'));
    expect(invoke).toHaveBeenCalledWith('chat_request', expect.objectContaining({ route: 'statusSet', body: { mode: 'dnd', text: '14시까지 회의', expires_at: null } }));
    fireEvent.click(row);
    fireEvent.click(screen.getByText('상태 지우기'));
    await waitFor(() => expect(row.textContent).toBe('온라인'));
    expect(invoke).toHaveBeenLastCalledWith('chat_request', expect.objectContaining({ body: { mode: 'auto', text: '', expires_at: null } }));
  });
  it('아바타를 누르면 프로필에 상태가 보이고 DM을 연다', async () => {
    const ctl = ctlWith([st({ mode: 'away', text: '외근 중' })]);
    render(<MemoryRouter><UserAvatar ctl={ctl} userId={BOB} name="밥" online /></MemoryRouter>);
    expect(screen.getByRole('img', { name: '자리 비움' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '밥 프로필 보기' }));
    const card = screen.getByRole('dialog', { name: '밥 프로필' });
    expect(card.textContent).toContain('자리 비움');
    expect(card.textContent).toContain('외근 중');
    fireEvent.click(screen.getByText('DM 보내기'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((ctl as unknown as { openDm: unknown }).openDm).toHaveBeenCalledWith([BOB]);
  });
});
