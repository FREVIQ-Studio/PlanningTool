// 마이크 처리: 장치 고르기 → 입력 음량 → 입력 감도(음성 감지)·푸시투톡 → 보낼 소리.
// - 보내는 트랙(track)은 한 번 만들면 바뀌지 않는다. 장치나 노이즈 억제·에코 제거를 바꾸면 안쪽 마이크만 다시 연다.
// - 소리 크기는 화면(설정의 막대, 마이크 시험)에 알린다.
// - ScriptProcessor를 쓴다: 창을 트레이로 숨겨도 타이머처럼 느려지지 않는다.
import { SILENCE_DB, initialGate, rmsDb, stepGate, autoThreshold, type GateState } from './gate';
import { getVoicePrefs, micConstraints, subscribeVoicePrefs, type VoicePrefs } from './prefs';

export interface MicLevel {
  /** 입력 음량을 곱한 뒤의 소리 크기(dB) */
  db: number;
  /** 지금 보내는 중 */
  open: boolean;
  /** 지금 쓰는 감도 문턱(dB) */
  thresholdDb: number;
}

type AC = typeof AudioContext;
const ctxClass = (): AC | null => (typeof window === 'undefined' ? null : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: AC }).webkitAudioContext ?? null));

const sourceKey = (p: VoicePrefs) => JSON.stringify([p.inputDeviceId, p.echoCancellation, p.noiseSuppression, p.autoGainControl]);

export class MicPipeline {
  readonly ctx: AudioContext;
  private dest: MediaStreamAudioDestinationNode;
  private inGain: GainNode;
  private proc: ScriptProcessorNode;
  private sink: GainNode;
  private src: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private gate: GateState = initialGate();
  private gain = 0;
  /** 마이크 끔이 아니고, 푸시투톡이면 키를 누르는 중 */
  private talk = true;
  private key = '';
  private levelFns = new Set<(l: MicLevel) => void>();
  private stopPrefs: () => void;
  private stopped = false;

  private constructor() {
    const C = ctxClass();
    if (!C) throw new Error('getUserMedia: 이 환경에서는 소리를 처리할 수 없습니다');
    this.ctx = new C();
    this.dest = this.ctx.createMediaStreamDestination();
    this.inGain = this.ctx.createGain();
    this.proc = this.ctx.createScriptProcessor(1024, 1, 1);
    // ScriptProcessor는 출력이 어딘가로 이어져야 돈다. 소리는 내지 않는다
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.inGain.connect(this.proc);
    this.proc.connect(this.dest);
    this.proc.connect(this.sink);
    this.sink.connect(this.ctx.destination);
    this.proc.onaudioprocess = (e) => this.process(e.inputBuffer.getChannelData(0), e.outputBuffer.getChannelData(0));
    this.applyGain(getVoicePrefs());
    this.stopPrefs = subscribeVoicePrefs(() => this.onPrefs());
  }

  /** 마이크를 열어 만든다(권한을 묻는다) */
  static async create(): Promise<MicPipeline> {
    const m = new MicPipeline();
    try {
      await m.acquire();
      await m.ctx.resume().catch(() => {});
    } catch (e) {
      m.stop();
      throw e;
    }
    return m;
  }

  /** 보낼 소리 */
  get track(): MediaStreamTrack {
    return this.dest.stream.getAudioTracks()[0]!;
  }

  /** 마이크 끔·푸시투톡을 반영한다. false면 아무 소리도 보내지 않는다 */
  setTalk(open: boolean): void {
    this.talk = open;
  }

  onLevel(fn: (l: MicLevel) => void): () => void {
    this.levelFns.add(fn);
    return () => { this.levelFns.delete(fn); };
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.stopPrefs();
    this.proc.onaudioprocess = null;
    this.releaseSource();
    for (const t of this.dest.stream.getTracks()) t.stop();
    void this.ctx.close().catch(() => {});
  }

  private async acquire(): Promise<void> {
    const p = getVoicePrefs();
    const key = sourceKey(p);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(p), video: false });
    } catch (e) {
      // 고른 장치가 빠졌으면 기본 장치로
      if (!p.inputDeviceId || !(e instanceof Error) || !/NotFound|Overconstrained/i.test(e.name)) throw e;
      stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints({ ...p, inputDeviceId: '' }), video: false });
    }
    if (this.stopped) { for (const t of stream.getTracks()) t.stop(); return; }
    this.releaseSource();
    this.stream = stream;
    this.key = key;
    this.src = this.ctx.createMediaStreamSource(stream);
    this.src.connect(this.inGain);
  }

  private releaseSource(): void {
    this.src?.disconnect();
    this.src = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
  }

  private applyGain(p: VoicePrefs): void {
    this.inGain.gain.value = p.inputVolume / 100;
  }

  private onPrefs(): void {
    const p = getVoicePrefs();
    this.applyGain(p);
    if (sourceKey(p) !== this.key) void this.acquire().catch(() => {});
  }

  private process(inp: Float32Array, out: Float32Array): void {
    const p = getVoicePrefs();
    const db = rmsDb(inp);
    this.gate = stepGate(this.gate, db, performance.now(), { auto: p.sensitivityAuto, thresholdDb: p.sensitivityDb });
    const open = this.talk && (p.talkMode === 'ptt' || this.gate.open);
    const target = open ? 1 : 0;
    // 약 5ms에 걸쳐 바꿔 딸깍 소리를 없앤다
    const step = 1 / Math.max(1, this.ctx.sampleRate * 0.005);
    let g = this.gain;
    for (let i = 0; i < inp.length; i++) {
      if (g < target) g = Math.min(target, g + step);
      else if (g > target) g = Math.max(target, g - step);
      out[i] = inp[i]! * g;
    }
    this.gain = g;
    if (this.levelFns.size) {
      const l: MicLevel = { db: Number.isFinite(db) ? db : SILENCE_DB, open, thresholdDb: p.sensitivityAuto ? autoThreshold(this.gate.floorDb) : p.sensitivityDb };
      for (const f of this.levelFns) f(l);
    }
  }
}

/** dB(-100~0)를 막대 길이(0~1)로 */
export const dbToBar = (db: number) => Math.min(1, Math.max(0, (db + 100) / 100));
