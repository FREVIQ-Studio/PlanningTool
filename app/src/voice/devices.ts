// 마이크·스피커 목록. 장치를 꽂고 빼면 따라간다. 권한을 받기 전에는 이름이 비어 있다.
import { useEffect, useState } from 'react';

export interface AudioDevice {
  deviceId: string;
  label: string;
}

export interface AudioDevices {
  inputs: AudioDevice[];
  outputs: AudioDevice[];
  /** 장치 이름을 볼 수 있다(마이크 권한을 받음) */
  named: boolean;
}

const EMPTY: AudioDevices = { inputs: [], outputs: [], named: false };

export async function listAudioDevices(): Promise<AudioDevices> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return EMPTY;
  const all = await navigator.mediaDevices.enumerateDevices();
  const pick = (kind: MediaDeviceKind) => all
    .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${kind === 'audioinput' ? '마이크' : '스피커'} ${i + 1}` }));
  return { inputs: pick('audioinput'), outputs: pick('audiooutput'), named: all.some((d) => !!d.label) };
}

/** 권한을 한 번 받아 장치 이름을 보이게 한다 */
export async function askMicPermission(): Promise<void> {
  const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  for (const t of s.getTracks()) t.stop();
}

export function useAudioDevices(): [AudioDevices, () => void] {
  const [d, setD] = useState<AudioDevices>(EMPTY);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let gone = false;
    const load = () => { void listAudioDevices().then((x) => { if (!gone) setD(x); }).catch(() => {}); };
    load();
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => { gone = true; navigator.mediaDevices?.removeEventListener?.('devicechange', load); };
  }, [tick]);
  return [d, () => setTick((n) => n + 1)];
}
