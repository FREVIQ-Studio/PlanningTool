// 입력 감도(음성 감지) 판단. 소리 크기(dB)를 받아 마이크를 열지 닫을지 정한다. 순수 계산이라 시험한다.
// - 수동: 문턱보다 크면 연다.
// - 자동: 주변 소음 크기(바닥)를 따라가며 바닥보다 충분히 크면 연다.
// - 한 번 열리면 잠깐(hold) 더 열어 두어 말끝이 잘리지 않게 한다.

export const SILENCE_DB = -100;

export function rmsDb(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  if (rms <= 0) return SILENCE_DB;
  return Math.max(SILENCE_DB, 20 * Math.log10(rms));
}

export interface GateOptions {
  auto: boolean;
  thresholdDb: number;
  /** 닫기 전 더 열어 두는 시간(ms) */
  holdMs?: number;
}

export interface GateState {
  open: boolean;
  floorDb: number;
  /** 이 시각까지는 열어 둔다 */
  holdUntil: number;
}

export const initialGate = (): GateState => ({ open: false, floorDb: -70, holdUntil: 0 });

/** 자동 감도에서 쓰는 실제 문턱 */
export function autoThreshold(floorDb: number): number {
  return Math.min(-30, Math.max(-60, floorDb + 14));
}

/** 한 덩어리(약 20ms)의 소리 크기를 받아 다음 상태를 낸다 */
export function stepGate(s: GateState, db: number, now: number, o: GateOptions): GateState {
  const hold = o.holdMs ?? 300;
  // 바닥: 조용해지면 빨리 내려가고, 시끄러워지면 천천히 올라간다(말소리를 바닥으로 삼지 않게)
  let floorDb = s.floorDb;
  if (db < floorDb) floorDb = floorDb + (db - floorDb) * 0.3;
  else floorDb = Math.min(db, floorDb + 0.05);
  const threshold = o.auto ? autoThreshold(floorDb) : o.thresholdDb;
  if (db >= threshold) return { open: true, floorDb, holdUntil: now + hold };
  return { open: now < s.holdUntil, floorDb, holdUntil: s.holdUntil };
}
