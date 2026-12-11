// Folio 알림 소리 만들기 (0.6.3). 다른 앱의 소리를 쓰지 않고 여기서 합성한다.
//   node scripts/gen-notify-sounds.mjs          → src-tauri/sounds/<id>.wav 를 다시 쓴다
//   node scripts/gen-notify-sounds.mjs --check  → 지금 파일이 이 스크립트 결과와 같은지만 본다
//
// 모두 24 kHz 16비트 모노 WAV. 같은 크기로 들리도록 소리가 나는 부분의 RMS를 맞추고(-16 dBFS), 꼭짓점은 -1 dBFS 아래로 둔다.
// 잡음은 고정 씨앗의 난수라 매번 같은 파일이 나온다.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RATE = 24000;
const TARGET_RMS = 10 ** (-16 / 20);
const PEAK_MAX = 10 ** (-1 / 20);
const TAU = Math.PI * 2;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const buf = (sec) => new Float64Array(Math.round(sec * RATE));

/** 감쇠하는 음 하나를 더한다. partials: [배수, 세기, 감쇠 시간(초)] */
function tone(out, at, freq, partials, attack = 0.004) {
  const start = Math.round(at * RATE);
  for (let i = start; i < out.length; i++) {
    const t = (i - start) / RATE;
    const env = Math.min(1, t / attack);
    let v = 0;
    for (const [mul, amp, decay] of partials) v += amp * Math.exp(-t / decay) * Math.sin(TAU * freq * mul * t);
    out[i] += env * v;
  }
}

const SOUNDS = {
  /** 맑은 차임: 두 음(C6 → G6)이 겹친다 */
  chime() {
    const o = buf(0.9);
    const p = [[1, 1, 0.35], [2, 0.25, 0.18], [3.01, 0.08, 0.1]];
    tone(o, 0, 1046.5, p);
    tone(o, 0.09, 1568, p);
    return o;
  },
  /** 톡: 음높이가 빨리 내려가는 짧은 소리 */
  pop() {
    const o = buf(0.18);
    let phase = 0;
    for (let i = 0; i < o.length; i++) {
      const t = i / RATE;
      const f = 320 + 700 * Math.exp(-t / 0.018);
      phase += TAU * f / RATE;
      o[i] = Math.min(1, t / 0.002) * Math.exp(-t / 0.035) * Math.sin(phase);
    }
    return o;
  },
  /** 핑: 높은 음 하나 */
  ping() {
    const o = buf(0.6);
    tone(o, 0, 1760, [[1, 1, 0.22], [2, 0.18, 0.08], [4.2, 0.04, 0.03]], 0.002);
    return o;
  },
  /** 작은 종: 종처럼 어긋난 배음 */
  bell() {
    const o = buf(1.2);
    tone(o, 0, 880, [[1, 1, 0.5], [2, 0.6, 0.35], [2.76, 0.35, 0.25], [5.4, 0.18, 0.12], [8.93, 0.06, 0.06]], 0.002);
    return o;
  },
  /** 마림바: 나무 막대 두 음(A5 → E6) */
  marimba() {
    const o = buf(0.6);
    const p = [[1, 1, 0.16], [3.93, 0.25, 0.03], [9.2, 0.05, 0.01]];
    tone(o, 0, 880, p, 0.002);
    tone(o, 0.11, 1318.5, p, 0.002);
    return o;
  },
  /** 두드림: 나무를 두 번 두드리는 소리 */
  knock() {
    const o = buf(0.32);
    const noise = rng(7);
    for (const at of [0, 0.12]) {
      tone(o, at, 620, [[1, 1, 0.03], [2.3, 0.4, 0.015]], 0.001);
      const start = Math.round(at * RATE);
      let lp = 0;
      for (let i = start; i < Math.min(o.length, start + RATE * 0.02); i++) {
        const t = (i - start) / RATE;
        lp += 0.35 * ((noise() * 2 - 1) - lp);
        o[i] += 0.5 * Math.exp(-t / 0.004) * lp;
      }
    }
    return o;
  },
  /** 통화 벨(0.7.1, 알림 소리 선택지에는 없다): 두 음을 빠르게 번갈아 두 번 울린다. 통화 창이 2.5초마다 되풀이한다 */
  ring() {
    const o = buf(1.25);
    const p = [[1, 1, 0.09], [2, 0.3, 0.05], [3, 0.1, 0.03]];
    for (const burst of [0, 0.55]) for (let k = 0; k < 6; k++) tone(o, burst + k * 0.06, k % 2 ? 1318.5 : 1046.5, p, 0.003);
    return o;
  },
};

export const SOUND_IDS = Object.keys(SOUNDS);

/** 소리 나는 부분(꼭짓점의 1% 넘는 곳)의 RMS를 맞추고 꼭짓점을 제한한다. 끝 10ms는 0으로 줄인다 */
export function normalize(x) {
  const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
  let sum = 0, n = 0;
  for (const v of x) if (Math.abs(v) > peak * 0.01) { sum += v * v; n++; }
  const rms = Math.sqrt(sum / Math.max(1, n)) || 1;
  const gain = Math.min(TARGET_RMS / rms, PEAK_MAX / peak);
  const fade = Math.round(0.01 * RATE);
  return x.map((v, i) => v * gain * Math.min(1, (x.length - 1 - i) / fade));
}

export function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export function render(id) {
  return wav(normalize(SOUNDS[id]()));
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const dir = join(fileURLToPath(new URL('..', import.meta.url)), 'src-tauri', 'sounds');
  const check = process.argv.includes('--check');
  mkdirSync(dir, { recursive: true });
  let bad = 0;
  for (const id of SOUND_IDS) {
    const bytes = render(id);
    const path = join(dir, `${id}.wav`);
    if (check) {
      let same = false;
      try { same = readFileSync(path).equals(bytes); } catch { same = false; }
      if (!same) { bad++; console.error(`다름: ${path}`); }
    } else {
      writeFileSync(path, bytes);
      console.log(`${id}.wav ${(bytes.length / 1024).toFixed(1)} KB`);
    }
  }
  if (bad) process.exit(1);
}
