// 음성 설정 패널과 사람별 음량 메뉴(0.7.x)
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VoiceSettingsPanel } from './VoiceSettingsPanel';
import { UserVolumeMenu } from './UserVolumeMenu';
import { getUserVolume, getVoicePrefs, resetVoicePrefsCache } from './prefs';

beforeEach(() => { localStorage.clear(); resetVoicePrefsCache(); });
afterEach(() => cleanup());

describe('voice settings panel', () => {
  it('changes volumes, processing and talk mode, and records a push-to-talk key', () => {
    render(<VoiceSettingsPanel />);
    fireEvent.change(screen.getByLabelText('입력 음량'), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText('출력 음량'), { target: { value: '40' } });
    fireEvent.click(screen.getByLabelText('노이즈 억제'));
    fireEvent.click(screen.getByLabelText('에코 제거'));
    expect(getVoicePrefs()).toMatchObject({ inputVolume: 150, outputVolume: 40, noiseSuppression: false, echoCancellation: false });

    fireEvent.click(screen.getByLabelText('입력 감도 자동으로 정하기'));
    fireEvent.change(screen.getByLabelText('입력 감도'), { target: { value: '-35' } });
    expect(getVoicePrefs()).toMatchObject({ sensitivityAuto: false, sensitivityDb: -35 });

    fireEvent.click(screen.getByLabelText('푸시투톡'));
    expect(getVoicePrefs().talkMode).toBe('ptt');
    fireEvent.click(screen.getByText('키 정하기'));
    fireEvent.keyDown(window, { code: 'KeyV', key: 'v' });
    expect(screen.getByRole('alert').textContent).toContain('Ctrl');
    expect(getVoicePrefs().pttKey).toBeNull();
    fireEvent.click(screen.getByText('키 정하기'));
    fireEvent.keyDown(window, { code: 'F8', key: 'F8' });
    expect(getVoicePrefs().pttKey).toBe('F8');
    expect(screen.getByText('F8')).toBeTruthy();
  });
});

describe('per-user volume menu', () => {
  it('sets volume 0~200% and mute for one person, only on this PC', () => {
    let closed = 0;
    render(<UserVolumeMenu userId="u2" name="민지" x={10} y={10} onClose={() => closed++} />);
    fireEvent.change(screen.getByLabelText('민지 음량'), { target: { value: '180' } });
    fireEvent.click(screen.getByLabelText(/음소거/));
    expect(getUserVolume('u2')).toEqual({ volume: 180, muted: true });
    fireEvent.click(screen.getByText('되돌리기'));
    expect(getUserVolume('u2')).toEqual({ volume: 100, muted: false });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closed).toBe(1);
  });
});
