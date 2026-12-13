// 통화 창 0.7.2: 화면 공유 미리보기·크게 보기·팝아웃, 빠른 설정, 음량 막대, 사람별 음량, 두 번 눌러 Folio 열기, 연결 품질
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { idleVoice, type ScreenShare, type VoiceState } from '../chat/voice';
import { callWindowView, DEFAULT_FLOAT, isCallAction, latencyLevel, latencyText, type CallAction, type ViewInput } from '../chat/calls';
import { CallCard } from './CallCard';
import { fitSize, ScreenFrames } from './frames';

afterEach(cleanup);

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';

function share(id: string, identity = BOB, local = false): ScreenShare {
  return { id, identity, local, hasAudio: false, attach: vi.fn(), detach: vi.fn() };
}

function input(v: Partial<VoiceState> = {}, over: Partial<ViewInput> = {}): ViewInput {
  return {
    calls: { calls: {}, dismissed: [], outgoing: null, busy: false },
    incoming: null,
    voice: { ...idleVoice, channelId: 4, phase: 'connected', ...v },
    screenFn: true,
    me: ME,
    names: { [ME]: '나민', [BOB]: '김밥' },
    channelName: () => '#회의',
    voiceUsers: () => [BOB],
    prefs: DEFAULT_FLOAT,
    mainFocused: false,
    audio: {
      inputVolume: 100, outputVolume: 80, inputDeviceId: '', outputDeviceId: 'spk2',
      inputs: [{ deviceId: 'mic1', label: '헤드셋 마이크' }], outputs: [{ deviceId: 'spk2', label: '모니터 스피커' }],
    },
    userVolume: (u) => (u === BOB ? { volume: 150, muted: false } : { volume: 100, muted: false }),
    latencyMs: 42,
    ...over,
  };
}

function card(view = callWindowView(input()), frames: Record<string, string> = {}) {
  const sent: CallAction[] = [];
  const drag = vi.fn();
  const r = render(<CallCard view={view} send={(a) => sent.push(a)} frames={frames} drag={drag} />);
  return { sent, drag, ...r };
}

describe('call window view 0.7.2', () => {
  it('carries screens, my audio settings, per-person volume and latency', () => {
    const v = callWindowView(input({ screens: [share('s1')] }));
    expect(v.screens).toEqual([{ id: 's1', name: '김밥', local: false }]);
    expect(v.people.find((p) => p.id === BOB)).toMatchObject({ volume: 150, userMuted: false, sharing: true });
    expect(v.people.find((p) => p.id === ME)?.volume).toBeUndefined();
    expect(v.audio.outputVolume).toBe(80);
    expect(v.latencyMs).toBe(42);
    expect(callWindowView(input({ phase: 'connecting' })).latencyMs).toBeNull();
  });

  it('accepts only well-formed actions from the call window', () => {
    expect(isCallAction({ type: 'watch', id: 's1' })).toBe(true);
    expect(isCallAction({ type: 'watch', id: null })).toBe(true);
    expect(isCallAction({ type: 'popout', id: '' })).toBe(false);
    expect(isCallAction({ type: 'audio', patch: { outputVolume: 120 } })).toBe(true);
    expect(isCallAction({ type: 'audio', patch: { outputVolume: 500 } })).toBe(false);
    expect(isCallAction({ type: 'audio', patch: { pttKey: 'F8' } })).toBe(false);
    expect(isCallAction({ type: 'audio', patch: {} })).toBe(false);
    expect(isCallAction({ type: 'userVolume', userId: BOB, volume: 50 })).toBe(true);
    expect(isCallAction({ type: 'userVolume', userId: BOB, muted: 'yes' })).toBe(false);
    expect(isCallAction({ type: 'settings' })).toBe(true);
    expect(isCallAction({ type: 'screen' })).toBe(true);
    expect(isCallAction({ type: 'screen', quality: 'text' })).toBe(true);
    expect(isCallAction({ type: 'screen', quality: '4k' })).toBe(false);
  });

  it('describes connection quality', () => {
    expect(latencyLevel(30)).toBe('good');
    expect(latencyLevel(120)).toBe('fair');
    expect(latencyLevel(400)).toBe('poor');
    expect(latencyText(42.4)).toBe('연결 품질 좋음 · 지연 42ms');
    expect(latencyText(null)).toBe('연결 품질을 재는 중');
  });
});

describe('call window card 0.7.2', () => {
  it('opens Folio on double click of the bar and drags on a single press', () => {
    const { sent, drag } = card();
    const head = screen.getByRole('region', { name: '#회의 통화 막대' }).querySelector('header')!;
    fireEvent.mouseDown(head, { button: 0, detail: 1 });
    expect(drag).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(head, { button: 0, detail: 2 });
    fireEvent.doubleClick(head);
    expect(drag).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([{ type: 'open' }]);
    // 단추 위에서는 끌지 않는다
    fireEvent.mouseDown(screen.getByRole('button', { name: '접기' }), { button: 0, detail: 1 });
    expect(drag).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('img', { name: '연결 품질 좋음 · 지연 42ms' })).toBeTruthy();
  });

  it('shows screen previews, enlarges on click and pops out', () => {
    const view = callWindowView(input({ screens: [share('s1')] }));
    const { sent, rerender } = card(view, { s1: 'data:image/jpeg;base64,AAA' });
    fireEvent.click(screen.getByRole('button', { name: '김밥의 화면 크게 보기' }));
    expect(sent).toEqual([{ type: 'watch', id: 's1' }]);
    expect(screen.getByRole('figure', { name: '김밥의 화면(크게)' })).toBeTruthy();
    expect((screen.getByRole('img', { name: '김밥의 화면' }) as HTMLImageElement).src).toContain('data:image/jpeg');
    fireEvent.click(screen.getByRole('button', { name: '팝업창으로 빼기' }));
    expect(sent.at(-1)).toEqual({ type: 'popout', id: 's1' });
    fireEvent.click(screen.getByRole('button', { name: '전체화면' }));
    expect(sent.at(-1)).toEqual({ type: 'fullscreen', id: 's1' });
    fireEvent.click(screen.getByRole('button', { name: '작게 보기' }));
    expect(sent.at(-1)).toEqual({ type: 'watch', id: null });
    // 크게 보던 공유가 끝나면 작게 돌아간다
    fireEvent.click(screen.getByRole('button', { name: '김밥의 화면 크게 보기' }));
    rerender(<CallCard view={callWindowView(input({ screens: [] }))} send={(a) => sent.push(a)} />);
    expect(sent.at(-1)).toEqual({ type: 'watch', id: null });
    expect(screen.queryByRole('figure')).toBeNull();
  });

  it('goes full screen on double click of a preview instead of enlarging or opening Folio', () => {
    vi.useFakeTimers();
    try {
      const { sent } = card(callWindowView(input({ screens: [share('s1')] })), { s1: 'data:image/jpeg;base64,AAA' });
      const thumb = screen.getByRole('button', { name: '김밥의 화면 크게 보기' });
      fireEvent.click(thumb, { detail: 1 });
      fireEvent.click(thumb, { detail: 2 });
      fireEvent.doubleClick(thumb);
      act(() => { vi.advanceTimersByTime(1000); });
      expect(sent).toEqual([{ type: 'fullscreen', id: 's1' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides while a share is watched full screen and offers stopped shares again', () => {
    expect(callWindowView(input({ screens: [share('s1')] }, { watchingFull: true })).mode).toBe('none');
    const { sent } = card(callWindowView(input({ screens: [{ ...share('s1'), stopped: true }] })));
    fireEvent.click(screen.getByRole('button', { name: '김밥의 화면 다시 보기' }));
    expect(sent).toEqual([{ type: 'resume', id: 's1' }]);
    expect(isCallAction({ type: 'resume', id: 's1' })).toBe(true);
    expect(isCallAction({ type: 'fullscreen' })).toBe(false);
  });

  it('opens quick settings from the gear and the full settings from there', () => {
    const { sent } = card();
    fireEvent.click(screen.getByRole('button', { name: '빠른 설정' }));
    fireEvent.change(screen.getByRole('combobox', { name: '마이크 장치' }), { target: { value: 'mic1' } });
    fireEvent.change(screen.getByRole('slider', { name: '헤드셋 음량' }), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: '전체 음성·비디오 설정 열기' }));
    expect(sent).toEqual([
      { type: 'audio', patch: { inputDeviceId: 'mic1' } },
      { type: 'audio', patch: { outputVolume: 120 } },
      { type: 'settings' },
    ]);
    expect((screen.getByRole('combobox', { name: '스피커 장치' }) as HTMLSelectElement).value).toBe('spk2');
  });

  it('opens volume sliders by right click or long press on the mic and headset buttons', () => {
    vi.useFakeTimers();
    try {
      const { sent } = card();
      fireEvent.contextMenu(screen.getByRole('button', { name: '마이크 끄기' }));
      fireEvent.change(screen.getByRole('slider', { name: '마이크 음량' }), { target: { value: '150' } });
      expect(sent).toEqual([{ type: 'audio', patch: { inputVolume: 150 } }]);
      const head = screen.getByRole('button', { name: '헤드셋 끄기' });
      fireEvent.pointerDown(head, { button: 0 });
      act(() => { vi.advanceTimersByTime(600); });
      fireEvent.pointerUp(head);
      fireEvent.click(head); // 길게 누른 뒤의 클릭은 헤드셋을 끄지 않는다
      expect(sent.some((a) => a.type === 'deafen')).toBe(false);
      expect(screen.getByRole('group', { name: '헤드셋 음량' })).toBeTruthy();
      fireEvent.click(head);
      expect(sent.at(-1)).toEqual({ type: 'deafen' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('changes one person volume by right click on them', () => {
    const { sent } = card();
    const bob = screen.getByText('김밥').closest('li')!;
    expect(bob.textContent).toContain('150%');
    fireEvent.contextMenu(bob);
    fireEvent.change(screen.getByRole('slider', { name: '김밥 목소리 음량' }), { target: { value: '60' } });
    expect(screen.queryByRole('slider', { name: '김밥 공유 소리 음량' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: '나에게만 음소거' }));
    expect(sent).toEqual([{ type: 'userVolume', userId: BOB, volume: 60 }, { type: 'userVolume', userId: BOB, muted: true }]);
    // 나는 오른쪽 클릭해도 열리지 않는다
    fireEvent.contextMenu(screen.getByText('나민 (나)').closest('li')!);
    expect(screen.queryByRole('slider', { name: /나민/ })).toBeNull();
  });

  it('marks who turned off their mic or headset', () => {
    const view = callWindowView(input({ muted: true, peers: { [BOB]: { muted: true, deafened: true } } }));
    expect(view.people.find((p) => p.id === ME)).toMatchObject({ micOff: true, deafened: false });
    card(view);
    expect(screen.getByText('김밥').closest('li')!.querySelector('[aria-label="헤드셋 끔"]')).toBeTruthy();
    expect(screen.getByText('나민 (나)').closest('li')!.querySelector('[aria-label="마이크 끔"]')).toBeTruthy();
    expect(callWindowView(input()).people.every((p) => !p.micOff)).toBe(true);
  });

  it('changes the stream sound apart from the voice while that person shares with sound', () => {
    const vols = { streamVolume: () => ({ volume: 70, muted: false }) };
    const shared = { screens: [{ ...share('s1'), hasAudio: true }] };
    expect(callWindowView(input({ screens: [share('s1')] }, vols)).people.find((p) => p.id === BOB)?.stream).toBeUndefined();
    const { sent } = card(callWindowView(input(shared, vols)));
    fireEvent.contextMenu(screen.getByText('김밥', { selector: '.cw-name' }).closest('li')!);
    const s = screen.getByRole<HTMLInputElement>('slider', { name: '김밥 공유 소리 음량' });
    expect(s.value).toBe('70');
    fireEvent.change(s, { target: { value: '20' } });
    expect(sent).toEqual([{ type: 'streamVolume', userId: BOB, volume: 20, muted: false }]);
    expect(isCallAction(sent[0])).toBe(true);
    expect(isCallAction({ type: 'streamVolume', userId: BOB, volume: 900 })).toBe(false);
  });
});

describe('screen frames', () => {
  it('keeps the aspect ratio and never upscales', () => {
    expect(fitSize(1920, 1080, 320)).toEqual({ w: 320, h: 180 });
    expect(fitSize(200, 100, 320)).toEqual({ w: 200, h: 100 });
    expect(fitSize(0, 0, 320)).toEqual({ w: 0, h: 0 });
  });

  it('attaches hidden videos only while running and detaches when a share ends', () => {
    const sink = vi.fn();
    const f = new ScreenFrames(sink);
    const a = share('a');
    f.update([a], null, false);
    expect(a.attach).not.toHaveBeenCalled();
    f.update([a], 'a', true);
    expect(a.attach).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('video[data-call-frame]').length).toBe(1);
    f.tick(); // 영상 크기가 아직 없으면 그리지 않는다
    expect(sink).not.toHaveBeenCalled();
    f.update([], null, true);
    expect(a.detach).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('video[data-call-frame]').length).toBe(0);
    f.dispose();
  });
});
