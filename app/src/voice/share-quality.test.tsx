// 화면 공유 화질: 프리셋 상한, 시작 메뉴, 고른 값 기억
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenShareButton } from '../chat/VoiceRoom';
import { idleVoice, VoiceClient, type RoomLike } from '../chat/voice';
import { getVoicePrefs, normalizePrefs, resetVoicePrefsCache } from './prefs';
import { captureVideo, DEFAULT_SHARE_QUALITY, publishVideo, sharePreset } from './shareQuality';

beforeEach(() => { localStorage.clear(); resetVoicePrefsCache(); });
afterEach(cleanup);

describe('share presets', () => {
  it('keeps the default at what 0.8.0 sends and caps the others', () => {
    expect(DEFAULT_SHARE_QUALITY).toBe('normal');
    expect(publishVideo(sharePreset('normal'))).toEqual({ screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: 15, priority: 'medium' }, simulcast: false });
    expect(captureVideo(sharePreset('normal'))).toMatchObject({ width: { max: 1920 }, height: { max: 1080 } });
    // 글자: 더 선명하지만 서버가 내보내는 양은 일반과 같다
    expect(publishVideo(sharePreset('text'))).toMatchObject({ screenShareEncoding: { maxBitrate: 2_500_000 }, degradationPreference: 'maintain-resolution' });
    expect(sharePreset('text').height).toBeGreaterThan(1080);
    expect(publishVideo(sharePreset('motion'))).toMatchObject({ screenShareEncoding: { maxBitrate: 4_000_000, maxFramerate: 60 }, degradationPreference: 'maintain-framerate' });
  });

  it('falls back to the default for an unknown saved value', () => {
    expect(normalizePrefs({ shareQuality: '8k' }).shareQuality).toBe('normal');
    expect(normalizePrefs({ shareQuality: 'text' }).shareQuality).toBe('text');
  });
});

describe('share button', () => {
  const on = { ...idleVoice, channelId: 1, phase: 'connected' as const, canScreenShare: true };

  it('asks for the quality first, then starts with it', () => {
    const voice = { startScreenShare: vi.fn(), stopScreenShare: vi.fn() } as unknown as VoiceClient;
    const r = render(<ScreenShareButton voice={voice} v={on} icon />);
    fireEvent.click(screen.getByRole('button', { name: '화면 공유' }));
    expect(voice.startScreenShare).not.toHaveBeenCalled();
    const now = screen.getByRole('menuitemradio', { name: /일반/ });
    expect(now.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(now);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /글자 선명하게/ }));
    expect(voice.startScreenShare).toHaveBeenCalledWith('text');
    expect(screen.queryByRole('menu')).toBeNull();

    r.rerender(<ScreenShareButton voice={voice} v={{ ...on, screenSharing: true }} icon />);
    fireEvent.click(screen.getByRole('button', { name: '화면 공유 중지' }));
    expect(voice.stopScreenShare).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape without starting', () => {
    const voice = { startScreenShare: vi.fn() } as unknown as VoiceClient;
    render(<ScreenShareButton voice={voice} v={on} />);
    fireEvent.click(screen.getByRole('button', { name: '화면 공유' }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(voice.startScreenShare).not.toHaveBeenCalled();
  });
});

describe('voice client', () => {
  it('passes the chosen quality to the room and remembers it', async () => {
    const setScreenShare = vi.fn(async () => {});
    const room: RoomLike = {
      connect: async () => {}, disconnect: async () => {}, setMicEnabled: async () => {}, setOutputMuted: () => {}, on: () => {}, setScreenShare,
    };
    const token = `x.${btoa(JSON.stringify({ video: { canPublishSources: ['screen_share'] } }))}.x`;
    const v = new VoiceClient({ relay: async () => ({ ws_base: 'ws://x' }), join: async () => ({ token }), createRoom: async () => room });
    await v.join(1);
    await v.startScreenShare('motion');
    expect(setScreenShare).toHaveBeenLastCalledWith(true, 'motion');
    expect(getVoicePrefs().shareQuality).toBe('motion');
    await v.stopScreenShare();
    await v.startScreenShare();
    expect(setScreenShare).toHaveBeenLastCalledWith(true, 'motion');
  });
});
