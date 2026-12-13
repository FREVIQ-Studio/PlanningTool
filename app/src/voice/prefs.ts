// 음성 설정(이 PC에만 저장) (0.7.x 음성 고도화).
// - 장치, 입력·출력 음량, 입력 감도, 노이즈 억제·에코 제거, 말하기 방식(음성 감지·푸시투톡), 입장·퇴장 소리.
// - 사람별 음량(0~200%)과 사람별 음소거. 다른 사람에게는 영향이 없다.
// - 방송(화면 공유) 소리는 목소리와 따로 정한다.
// - React 밖에서도 읽고(음성 연결, 마이크 처리) React 안에서는 useVoicePrefs로 구독한다.
// - 음성 채널(chat/voice.ts)과 DM 통화가 함께 쓴다.
import { useSyncExternalStore } from 'react';
import { DEFAULT_SHARE_QUALITY, isShareQuality, type ShareQuality } from './shareQuality';

export type TalkMode = 'voice' | 'ptt';

export interface VoicePrefs {
  /** 마이크 장치(빈 값 = Windows 기본) */
  inputDeviceId: string;
  /** 스피커 장치(빈 값 = Windows 기본) */
  outputDeviceId: string;
  /** 입력 음량 % (0~200) */
  inputVolume: number;
  /** 출력 음량 % (0~200) */
  outputVolume: number;
  /** 입력 감도 자동 */
  sensitivityAuto: boolean;
  /** 수동 감도 문턱(dB, -100~0). 이보다 작은 소리는 보내지 않는다 */
  sensitivityDb: number;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  talkMode: TalkMode;
  /** 푸시투톡 키(전역 단축키 표기, 예: "F8", "Ctrl+Space"). null이면 정하지 않음 */
  pttKey: string | null;
  /** 키를 뗀 뒤 마이크를 닫기까지(ms) */
  pttReleaseMs: number;
  /** 마이크 끄기·헤드셋 끄기 전역 단축키(푸시투톡 키와 같은 표기). null이면 없음 */
  muteKey: string | null;
  deafenKey: string | null;
  /** 입장·퇴장·음소거 소리 */
  sounds: boolean;
  /** 화면 공유 화질(마지막에 고른 것) */
  shareQuality: ShareQuality;
}

export interface UserVolume {
  /** % (0~200) */
  volume: number;
  muted: boolean;
}

export const DEFAULT_PREFS: VoicePrefs = {
  inputDeviceId: '',
  outputDeviceId: '',
  inputVolume: 100,
  outputVolume: 100,
  sensitivityAuto: true,
  sensitivityDb: -50,
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
  talkMode: 'voice',
  pttKey: null,
  pttReleaseMs: 200,
  muteKey: null,
  deafenKey: null,
  sounds: true,
  shareQuality: DEFAULT_SHARE_QUALITY,
};

export const DEFAULT_USER_VOLUME: UserVolume = { volume: 100, muted: false };

export const PREFS_KEY = 'folio.voice.prefs';
export const USERS_KEY = 'folio.voice.users';
export const STREAMS_KEY = 'folio.voice.streams';

const clamp = (n: unknown, lo: number, hi: number, d: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const combo = (v: unknown) => (typeof v === 'string' && v.trim() && v.length <= 40 ? v : null);
const str = (v: unknown, d: string, max = 256) => (typeof v === 'string' && v.length <= max ? v : d);

/** 저장된 값을 믿지 않고 고친다(옛 판, 손으로 고친 값) */
export function normalizePrefs(raw: unknown): VoicePrefs {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_PREFS;
  return {
    inputDeviceId: str(o.inputDeviceId, d.inputDeviceId),
    outputDeviceId: str(o.outputDeviceId, d.outputDeviceId),
    inputVolume: Math.round(clamp(o.inputVolume, 0, 200, d.inputVolume)),
    outputVolume: Math.round(clamp(o.outputVolume, 0, 200, d.outputVolume)),
    sensitivityAuto: bool(o.sensitivityAuto, d.sensitivityAuto),
    sensitivityDb: Math.round(clamp(o.sensitivityDb, -100, 0, d.sensitivityDb)),
    noiseSuppression: bool(o.noiseSuppression, d.noiseSuppression),
    echoCancellation: bool(o.echoCancellation, d.echoCancellation),
    autoGainControl: bool(o.autoGainControl, d.autoGainControl),
    talkMode: o.talkMode === 'ptt' ? 'ptt' : 'voice',
    pttKey: combo(o.pttKey),
    pttReleaseMs: Math.round(clamp(o.pttReleaseMs, 0, 2000, d.pttReleaseMs)),
    muteKey: combo(o.muteKey),
    deafenKey: combo(o.deafenKey),
    sounds: bool(o.sounds, d.sounds),
    shareQuality: isShareQuality(o.shareQuality) ? o.shareQuality : d.shareQuality,
  };
}

function normalizeUsers(raw: unknown): Record<string, UserVolume> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, UserVolume> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || k.length > 64 || !v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    out[k] = { volume: Math.round(clamp(o.volume, 0, 200, 100)), muted: bool(o.muted, false) };
  }
  return out;
}

function load<T>(key: string, fix: (v: unknown) => T): T {
  try {
    return fix(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return fix(null);
  }
}

let prefs: VoicePrefs | null = null;
let users: Record<string, UserVolume> | null = null;
let streams: Record<string, UserVolume> | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export function subscribeVoicePrefs(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function getVoicePrefs(): VoicePrefs {
  return (prefs ??= load(PREFS_KEY, normalizePrefs));
}

export function setVoicePrefs(patch: Partial<VoicePrefs>): void {
  prefs = normalizePrefs({ ...getVoicePrefs(), ...patch });
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* 이번 실행만 */ }
  emit();
}

export function getUserVolumes(): Record<string, UserVolume> {
  return (users ??= load(USERS_KEY, normalizeUsers));
}

export function getUserVolume(userId: string): UserVolume {
  return getUserVolumes()[userId] ?? DEFAULT_USER_VOLUME;
}

/** 한 사람 값을 바꾼 새 표를 저장한다. 기본값이면 지운다 */
function putVolume(key: string, table: Record<string, UserVolume>, userId: string, patch: Partial<UserVolume>): Record<string, UserVolume> {
  const all = { ...table };
  const next = { ...(table[userId] ?? DEFAULT_USER_VOLUME), ...patch };
  next.volume = Math.round(clamp(next.volume, 0, 200, 100));
  if (next.volume === 100 && !next.muted) delete all[userId];
  else all[userId] = next;
  try { localStorage.setItem(key, JSON.stringify(all)); } catch { /* 이번 실행만 */ }
  return all;
}

export function setUserVolume(userId: string, patch: Partial<UserVolume>): void {
  users = putVolume(USERS_KEY, getUserVolumes(), userId, patch);
  emit();
}

export function getStreamVolumes(): Record<string, UserVolume> {
  return (streams ??= load(STREAMS_KEY, normalizeUsers));
}

/** 그 사람이 공유하는 화면의 소리 음량(목소리 음량과 따로). muted는 공유 소리만 끈 것이다 */
export function getStreamVolume(userId: string): UserVolume {
  return getStreamVolumes()[userId] ?? DEFAULT_USER_VOLUME;
}

export function setStreamVolume(userId: string, patch: Partial<UserVolume>): void {
  streams = putVolume(STREAMS_KEY, getStreamVolumes(), userId, patch);
  emit();
}

/** 시험용: 저장된 값을 다시 읽게 한다 */
export function resetVoicePrefsCache(): void {
  prefs = null;
  users = null;
  streams = null;
}

export function useVoicePrefs(): VoicePrefs {
  return useSyncExternalStore(subscribeVoicePrefs, getVoicePrefs, getVoicePrefs);
}

export function useUserVolume(userId: string): UserVolume {
  return useSyncExternalStore(subscribeVoicePrefs, () => getUserVolume(userId), () => getUserVolume(userId));
}

export function useStreamVolume(userId: string): UserVolume {
  return useSyncExternalStore(subscribeVoicePrefs, () => getStreamVolume(userId), () => getStreamVolume(userId));
}

/**
 * 한 사람 소리에 곱할 값(0~4). 헤드셋 끄기, 사람별 음소거, 사람별 음량 × 출력 음량.
 */
export function effectiveVolume(p: Pick<VoicePrefs, 'outputVolume'>, u: UserVolume, deafened: boolean): number {
  if (deafened || u.muted) return 0;
  return (u.volume / 100) * (p.outputVolume / 100);
}

/** 그 사람 공유 소리에 곱할 값. 나에게만 음소거(user.muted)와 헤드셋 끄기가 공유 소리에도 앞선다 */
export function effectiveStreamVolume(p: Pick<VoicePrefs, 'outputVolume'>, user: UserVolume, stream: UserVolume, deafened: boolean): number {
  return user.muted ? 0 : effectiveVolume(p, stream, deafened);
}

/** 사람별 목소리·공유 소리 설정을 모두 되돌린다 */
export function resetPersonVolumes(): void {
  users = {};
  streams = {};
  try { localStorage.removeItem(USERS_KEY); localStorage.removeItem(STREAMS_KEY); } catch { /* 이번 실행만 */ }
  emit();
}

/** 목소리나 공유 소리를 바꿔 둔 사람 수 */
export const changedPeople = (): number => new Set([...Object.keys(getUserVolumes()), ...Object.keys(getStreamVolumes())]).size;

/** getUserMedia 제약 */
export function micConstraints(p: VoicePrefs): MediaTrackConstraints {
  return {
    ...(p.inputDeviceId ? { deviceId: { exact: p.inputDeviceId } } : {}),
    echoCancellation: p.echoCancellation,
    noiseSuppression: p.noiseSuppression,
    autoGainControl: p.autoGainControl,
    channelCount: 1,
  };
}
