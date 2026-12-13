// 음성 효과음: 들어옴·나감·마이크 끔·켬. 파일 없이 짧은 음을 만든다. 고른 스피커로 낸다.
import { getVoicePrefs } from './prefs';

export type VoiceSound = 'join' | 'leave' | 'mute' | 'unmute' | 'deafen' | 'undeafen' | 'selfJoin' | 'selfLeave';

/** 음 높이(Hz)와 길이(초) 차례 */
const NOTES: Record<VoiceSound, [number, number][]> = {
  join: [[587, 0.08], [880, 0.12]],
  leave: [[880, 0.08], [587, 0.12]],
  selfJoin: [[523, 0.07], [659, 0.07], [784, 0.12]],
  selfLeave: [[784, 0.07], [659, 0.07], [523, 0.12]],
  mute: [[440, 0.07]],
  unmute: [[660, 0.07]],
  // 헤드셋은 두 음이라 화면을 보지 않아도 마이크와 구별된다
  deafen: [[440, 0.07], [294, 0.1]],
  undeafen: [[440, 0.07], [660, 0.1]],
};

let ctx: AudioContext | null = null;
let sinkId = '';

export function playVoiceSound(kind: VoiceSound): void {
  const p = getVoicePrefs();
  if (!p.sounds || typeof window === 'undefined' || !window.AudioContext) return;
  try {
    ctx ??= new AudioContext();
    const c = ctx;
    if (p.outputDeviceId !== sinkId && 'setSinkId' in c) {
      sinkId = p.outputDeviceId;
      void (c as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(sinkId).catch(() => {});
    }
    void c.resume().catch(() => {});
    const vol = 0.12 * Math.min(2, p.outputVolume / 100);
    let t = c.currentTime + 0.01;
    for (const [hz, len] of NOTES[kind]) {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'sine';
      o.frequency.value = hz;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(g).connect(c.destination);
      o.start(t);
      o.stop(t + len + 0.02);
      t += len * 0.85;
    }
  } catch {
    /* 소리를 못 내도 음성은 계속 */
  }
}
