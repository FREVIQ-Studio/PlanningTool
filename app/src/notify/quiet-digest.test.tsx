// 조용한 시간(요일·시간대)과 하루 한 번 요약
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined);
const rpc = vi.fn(async (..._a: unknown[]): Promise<unknown> => []);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../lib/native', async (orig) => ({ ...(await orig<typeof import('../lib/native')>()), isTauri: true }));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), rpc: (...a: unknown[]) => rpc(...a) }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: ME, display_name: '김민성' }, offline: false }) }));
vi.mock('../chat/ChatProvider', () => ({ useChatController: () => null }));

import type { MyWorkRow } from '../lib/queries/v3';
import { DEFAULT_GATE_PREFS, readGatePrefs, saveGatePrefs, type DigestPrefs } from './gatePrefs';
import { currentGate, setGate, useNotifyGateSync } from './gateStore';
import { OPEN_GATE, decideGate } from './gate';
import { inQuiet, quietUntil, untilText } from './quiet';
import { checkDigest, digestDue, digestToast, lastSlot, readDigestState, writeDigestState } from './digest';
import { dismissDueAlarm } from './dueAlarm';
import { DigestSettings, GateSettings } from './GateSettings';

const ME = '11111111-1111-4111-8111-111111111111';
// 2026-12-14는 월요일
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);
const work = (kind: MyWorkRow['kind'], due: string | null, id: number): MyWorkRow => ({ kind, id, title: 't', due, path: '/', sub: '', at: '' });
const toasts = () => invoke.mock.calls.filter((c) => c[0] === 'desktop_notify').map((c) => c[1]);

beforeEach(() => { localStorage.clear(); invoke.mockClear(); rpc.mockReset(); rpc.mockResolvedValue([]); setGate(OPEN_GATE); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('조용한 시간', () => {
  const night = [{ days: [1, 2, 3, 4, 5], start: '19:00', end: '09:00' }];
  it('자정을 넘는 시간대는 시작한 날의 요일을 따른다', () => {
    expect(inQuiet(night, at(14, 8, 59))).toBe(false); // 월 아침: 일요일 밤은 고르지 않았다
    expect(inQuiet(night, at(14, 18, 59))).toBe(false);
    expect(inQuiet(night, at(14, 19))).toBe(true);
    expect(inQuiet(night, at(15, 8, 59))).toBe(true);
    expect(inQuiet(night, at(15, 9))).toBe(false);
    expect(inQuiet(night, at(19, 8))).toBe(true); // 금 밤 → 토 아침
    expect(inQuiet(night, at(19, 20))).toBe(false);
  });
  it('낮 시간대, 여러 시간대, 요일 없음, 시작과 끝이 같으면 하루 종일', () => {
    const day = [{ days: [3], start: '10:00', end: '12:00' }, { days: [3], start: '12:00', end: '13:00' }];
    expect([inQuiet(day, at(16, 9, 59)), inQuiet(day, at(16, 10)), inQuiet(day, at(16, 12, 30)), inQuiet(day, at(16, 13)), inQuiet(day, at(17, 11))])
      .toEqual([false, true, true, false, false]);
    expect(inQuiet([{ days: [], start: '00:00', end: '23:59' }], at(16, 10))).toBe(false);
    const whole = [{ days: [6], start: '00:00', end: '00:00' }];
    expect([inQuiet(whole, at(18, 23, 59)), inQuiet(whole, at(19, 0)), inQuiet(whole, at(19, 23, 59)), inQuiet(whole, at(20, 0))]).toEqual([false, true, true, false]);
  });
  it('끝나는 때: 이어진 시간대는 이어서 보고, 일주일 내내면 없음', () => {
    expect(quietUntil(night, at(14, 20))).toEqual(at(15, 9));
    expect(quietUntil([{ days: [3], start: '10:00', end: '12:00' }, { days: [3], start: '11:30', end: '13:00' }], at(16, 10, 5))).toEqual(at(16, 13));
    expect(quietUntil(night, at(14, 12))).toBeNull();
    expect(quietUntil([{ days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:00' }], at(14, 12))).toBeNull();
    expect(untilText(at(14, 23, 5), at(14, 20))).toBe('23:05');
    expect(untilText(at(15, 9), at(14, 20))).toBe('내일 09:00');
    expect(untilText(at(17, 9), at(14, 20))).toBe('목요일 09:00');
  });
  it('시각이 되면 저절로 막고 풀어 Rust에 알린다', () => {
    vi.useFakeTimers({ now: at(14, 18, 59) });
    saveGatePrefs(ME, { quiet: { enabled: true, allowMentions: true, allowCalls: false, rules: night } });
    function Probe() { useNotifyGateSync(ME); return null; }
    render(<Probe />);
    expect(currentGate().popup).toBe(true);
    act(() => { vi.advanceTimersByTime(75_000); });
    expect(currentGate()).toMatchObject({ popup: false, mention: true, callWindow: false, reasons: ['quiet'] });
    expect(invoke).toHaveBeenLastCalledWith('notify_set_gate', { gate: { popup: false, mention: true, ring: false, clear: false } });
    vi.setSystemTime(at(15, 9)); // 절전에서 깨어남
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(currentGate().popup).toBe(true);
  });
});

describe('하루 요약', () => {
  const p: DigestPrefs = { enabled: true, days: [1, 2, 3, 4, 5], time: '10:00' };
  it('가장 최근 요약 시각', () => {
    expect(lastSlot(p, at(14, 9, 59))).toBe(at(11, 10).getTime()); // 지난 금요일
    expect(lastSlot(p, at(14, 10))).toBe(at(14, 10).getTime());
    expect(lastSlot({ ...p, days: [] }, at(14, 10))).toBeNull();
    expect(lastSlot({ ...p, days: [1] }, at(14, 9))).toBe(at(7, 10).getTime());
  });
  it('시각이 지나면 한 번, 꺼져 있었으면 다음 실행 때 한 번, 같은 날 두 번은 아니다', () => {
    const friday = { at: at(11, 10).getTime(), shown: '2026-12-11' };
    expect(digestDue(p, friday, at(14, 9, 59))).toBe(false);
    expect(digestDue(p, friday, at(14, 10))).toBe(true);
    expect(digestDue(p, friday, at(14, 16))).toBe(true); // 오후에 켬
    expect(digestDue(p, { at: at(14, 10).getTime(), shown: '2026-12-14' }, at(14, 16))).toBe(false);
    // 월요일에 종일 꺼 두고 화요일 아침에 켬: 바로 한 번, 10시에는 다시 뜨지 않음
    expect(digestDue(p, friday, at(15, 9))).toBe(true);
    expect(digestDue(p, { at: at(15, 9).getTime(), shown: '2026-12-15' }, at(15, 10, 1))).toBe(false);
    expect(digestDue({ ...p, enabled: false }, friday, at(14, 10))).toBe(false);
  });
  it('내 할 일과 같은 기준으로 세고, 종료일로부터 3일 지난 항목과 사용자가 지운 항목은 제외한다', () => {
    const rows = [
      work('doc', '2026-12-14', 1), // 오늘 마감
      work('issue', '2026-12-14', 2), // 오늘 마감
      work('issue', '2026-12-12', 3), // 2일 지남 (표시)
      work('issue', '2026-12-11', 7), // 3일 지남 (제외)
      work('doc', '2026-12-10', 8), // 4일 지남 (제외)
      work('review', null, 4), // 검토 대기
      work('doc', '2026-12-20', 5), // 미래
      work('question', null, 6),
    ];
    expect(digestToast(rows, '2026-12-14')).toEqual({ title: '오늘 챙길 일', body: '오늘 마감 2건 · 지남 1건 · 검토 대기 1건', path: '/my-tasks' });
    // 3일 지난 항목만 있으면 요약 팝업을 띄우지 않는다
    expect(digestToast([work('issue', '2026-12-11', 7), work('doc', '2026-12-01', 8)], '2026-12-14')).toBeNull();
    // 사용자가 지운 항목도 요약에서 빠진다
    expect(digestToast([work('issue', '2026-12-12', 3)], '2026-12-14', { 'issue:3': '2026-12-12' })).toBeNull();
    // 나중에 새 날짜로 바뀌면 다시 뜬다
    expect(digestToast([work('issue', '2026-12-14', 3)], '2026-12-14', { 'issue:3': '2026-12-12' })?.body).toBe('오늘 마감 1건');
    expect(digestToast([work('review', null, 1)], '2026-12-14')?.body).toBe('검토 대기 1건');
    expect(digestToast([work('doc', null, 1)], '2026-12-14')).toBeNull();
  });
  it('사용자가 지운 알람은 다음 요약 폴링 주기에도 다시 띄우지 않는다', async () => {
    const overdue = work('doc', '2026-12-13', 99);
    dismissDueAlarm(ME, overdue);
    writeDigestState(ME, { at: at(11, 10).getTime(), shown: '2026-12-11' });
    rpc.mockResolvedValue([overdue]);
    expect(await checkDigest(ME, () => at(14, 10, 1))).toBe('done');
    expect(toasts()).toHaveLength(0);
  });
  it('처음 쓰는 PC는 기준만 잡고, 막는 동안은 미루고, 풀리면 한 번 띄운다', async () => {
    rpc.mockResolvedValue([work('doc', '2026-12-14', 1)]);
    let now = at(14, 9);
    const clock = () => now;
    expect(await checkDigest(ME, clock)).toBe('wait');
    expect(readDigestState(ME)).toEqual({ at: at(14, 9).getTime(), shown: null });
    now = at(14, 10, 1);
    setGate(decideGate({ sharing: true, dnd: false, quiet: null }));
    expect(await checkDigest(ME, clock)).toBe('wait');
    expect(rpc).not.toHaveBeenCalled();
    setGate(OPEN_GATE);
    now = at(14, 11);
    expect(await checkDigest(ME, clock)).toBe('done');
    expect(toasts()).toEqual([{ title: '오늘 챙길 일', body: '오늘 마감 1건', path: '/my-tasks', mention: false }]);
    now = at(14, 18);
    expect(await checkDigest(ME, clock)).toBe('wait');
    expect(toasts()).toHaveLength(1);
  });
  it('자료를 받지 못하면 처리한 것으로 치지 않는다. 챙길 일이 없으면 띄우지 않고 넘어간다', async () => {
    writeDigestState(ME, { at: at(11, 10).getTime(), shown: '2026-12-11' });
    const clock = () => at(14, 10, 1);
    rpc.mockRejectedValueOnce(new Error('끊김'));
    expect(await checkDigest(ME, clock)).toBe('retry');
    expect(await checkDigest(ME, clock)).toBe('done');
    expect(toasts()).toHaveLength(0);
    expect(readDigestState(ME)?.shown).toBe('2026-12-14');
  });
});

describe('설정 화면', () => {
  it('조용한 시간을 켜고 요일·시각·허용·시간대 추가와 지우기를 저장한다', () => {
    render(<GateSettings />);
    expect(screen.queryByRole('button', { name: '시간대 추가' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /조용한 시간 쓰기/ }));
    fireEvent.click(screen.getByRole('button', { name: '토요일' }));
    fireEvent.change(screen.getByLabelText('시간대 1 시작'), { target: { value: '22:30' } });
    fireEvent.change(screen.getByLabelText('시간대 1 끝'), { target: { value: '' } }); // 지우는 중인 값은 무시
    expect(readGatePrefs(ME).quiet.rules).toEqual([{ days: [1, 2, 3, 4, 5, 6], start: '22:30', end: '09:00' }]);
    expect(screen.getByText('다음 날')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '시간대 추가' }));
    expect(readGatePrefs(ME).quiet.rules).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '시간대 1 지우기' }));
    expect(readGatePrefs(ME).quiet.rules).toEqual(DEFAULT_GATE_PREFS.quiet.rules);
    fireEvent.click(screen.getByRole('checkbox', { name: /DM 전화는 받기/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /@멘션은 받기/ }));
    expect(readGatePrefs(ME).quiet).toMatchObject({ enabled: true, allowCalls: false, allowMentions: false });
  });
  it('요약 시각을 이미 지난 시각으로 바꿔도 바로 뜨지 않는다', () => {
    vi.useFakeTimers({ now: at(14, 15) });
    writeDigestState(ME, { at: at(11, 10).getTime(), shown: '2026-12-11' });
    render(<DigestSettings />);
    fireEvent.change(screen.getByLabelText('요약 시각'), { target: { value: '14:00' } });
    const d = readGatePrefs(ME).digest;
    expect(d.time).toBe('14:00');
    expect(digestDue(d, readDigestState(ME)!, at(14, 15, 1))).toBe(false);
    expect(digestDue(d, readDigestState(ME)!, at(15, 14))).toBe(true);
  });
});
