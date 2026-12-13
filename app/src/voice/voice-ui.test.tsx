// 음성 설정 패널과 사람별 음량 메뉴(0.7.x)
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VoiceSettingsPanel } from './VoiceSettingsPanel';
import { UserVolumeMenu } from './UserVolumeMenu';
import { VoiceStateMark } from './VoiceStateMark';
import { getStreamVolume, getUserVolume, getVoicePrefs, resetVoicePrefsCache, setStreamVolume } from './prefs';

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
    fireEvent.click(within(screen.getByRole('group', { name: '푸시투톡 키' })).getByText('키 정하기'));
    fireEvent.keyDown(window, { code: 'KeyV', key: 'v' });
    expect(screen.getByRole('alert').textContent).toContain('Ctrl');
    expect(getVoicePrefs().pttKey).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: '푸시투톡 키' })).getByText('키 정하기'));
    fireEvent.keyDown(window, { code: 'F8', key: 'F8' });
    expect(getVoicePrefs().pttKey).toBe('F8');
    expect(screen.getByText('F8')).toBeTruthy();
  });
});

describe('mic and headset shortcuts', () => {
  const row = (name: string) => within(screen.getByRole('group', { name }));
  const record = (name: string, key: object) => { fireEvent.click(row(name).getByText('키 정하기')); fireEvent.keyDown(window, key); };

  it('starts empty, records a key, and refuses one another voice feature uses', () => {
    render(<VoiceSettingsPanel />);
    expect(getVoicePrefs()).toMatchObject({ muteKey: null, deafenKey: null });
    record('마이크 끄기·켜기', { code: 'F9' });
    expect(getVoicePrefs().muteKey).toBe('F9');
    record('헤드셋 끄기·켜기', { code: 'F9' });
    expect(row('헤드셋 끄기·켜기').getByRole('alert').textContent).toContain('마이크 끄기·켜기');
    expect(getVoicePrefs().deafenKey).toBeNull();
    record('헤드셋 끄기·켜기', { code: 'KeyD', ctrlKey: true, altKey: true });
    expect(getVoicePrefs().deafenKey).toBe('Ctrl+Alt+D');
    // '기본값으로'는 키를 지우지 않는다
    fireEvent.click(screen.getByText('기본값으로'));
    expect(getVoicePrefs()).toMatchObject({ muteKey: 'F9', deafenKey: 'Ctrl+Alt+D' });
    fireEvent.click(row('마이크 끄기·켜기').getByText('지우기'));
    expect(getVoicePrefs().muteKey).toBeNull();
  });
});

describe('peer state mark', () => {
  it('names what is off and shows nothing otherwise', () => {
    const r = render(<VoiceStateMark muted deafened={false} />);
    expect(screen.getByRole('img', { name: '마이크 끔' }).title).toBe('마이크 끔');
    r.rerender(<VoiceStateMark muted deafened />);
    expect(screen.getByRole('img', { name: '헤드셋 끔' })).toBeTruthy();
    r.rerender(<VoiceStateMark />);
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('per-user volume menu', () => {
  it('sets volume 0~200% and mute for one person, only on this PC', () => {
    let closed = 0;
    render(<UserVolumeMenu userId="u2" name="민지" x={10} y={10} onClose={() => closed++} />);
    fireEvent.change(screen.getByLabelText('민지 목소리 음량'), { target: { value: '180' } });
    fireEvent.click(screen.getByLabelText(/음소거/));
    expect(getUserVolume('u2')).toEqual({ volume: 180, muted: true });
    fireEvent.click(screen.getByText('되돌리기'));
    expect(getUserVolume('u2')).toEqual({ volume: 100, muted: false });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closed).toBe(1);
  });

  it('turns the voice off and back on without losing the volume', () => {
    render(<UserVolumeMenu userId="u2" name="민지" x={10} y={10} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('민지 목소리 음량'), { target: { value: '140' } });
    fireEvent.click(screen.getByRole('button', { name: '목소리 끄기' }));
    expect(getUserVolume('u2')).toEqual({ volume: 0, muted: false });
    fireEvent.click(screen.getByRole('button', { name: '목소리 켜기' }));
    expect(getUserVolume('u2').volume).toBe(140);
  });

  it('shows the stream sound only while that person shares with sound, and mute-for-me covers both', () => {
    const props = { userId: 'u2', name: '민지', x: 10, y: 10, onClose: () => {} };
    const r = render(<UserVolumeMenu {...props} />);
    expect(screen.queryByLabelText('민지 공유 소리 음량')).toBeNull();
    r.rerender(<UserVolumeMenu {...props} stream />);
    const slider = screen.getByLabelText<HTMLInputElement>('민지 공유 소리 음량');
    fireEvent.change(slider, { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: '공유 소리 끄기' }));
    expect(getStreamVolume('u2')).toEqual({ volume: 30, muted: true });
    expect(getUserVolume('u2')).toEqual({ volume: 100, muted: false });
    fireEvent.click(screen.getByRole('button', { name: '공유 소리 켜기' }));
    expect(getStreamVolume('u2')).toEqual({ volume: 30, muted: false });
    fireEvent.click(screen.getByLabelText(/나에게만 음소거/));
    expect(slider.disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('민지 목소리 음량').disabled).toBe(true);
    // 풀면 따로 정한 값이 그대로다
    fireEvent.click(screen.getByLabelText(/나에게만 음소거/));
    expect(slider).toMatchObject({ disabled: false, value: '30' });
  });

  it('resets voice and stream volumes together from settings', () => {
    setStreamVolume('u9', { volume: 20 });
    render(<VoiceSettingsPanel />);
    expect(screen.getByText(/1명 저장됨/)).toBeTruthy();
    fireEvent.click(screen.getByText('모두 되돌리기'));
    expect(getStreamVolume('u9').volume).toBe(100);
    expect(localStorage.getItem('folio.voice.streams')).toBeNull();
  });
});
