// DM 통화와 통화 창 (0.7.1).
// - 서버 신호(call.state 일시 이벤트, callStart·callAnswer·callDecline·callEnd)로 통화 상태를 알고, 음성 연결은 VoiceClient를 그대로 쓴다.
// - 통화 창(call.html, 항상 위 별도 창)에 보일 내용을 만든다: 전화가 오면 수신 창, 음성 채널이나 통화에 들어가 있으면 플로팅 막대.
// - React 밖에 두어 시험할 수 있게 한다. CallHost가 이 상태를 통화 창으로 보내고 통화 창의 버튼을 여기로 돌린다.
import type { CallEndReason, CallInfo } from './protocol';
import type { VoiceState } from './voice';
import { errorReason, errorText, isChatError } from './transport';
import { DEFAULT_SHARE_QUALITY, isShareQuality, type ShareQuality } from '../voice/shareQuality';

export type CallRoute = 'callStart' | 'callAnswer' | 'callDecline' | 'callEnd';

/** VoiceClient에서 쓰는 만큼(화면 공유 함수는 (A)가 더한다. 없으면 버튼을 숨긴다) */
export interface VoiceLike {
  get(): VoiceState;
  subscribe(fn: () => void): () => void;
  join(channelId: number): Promise<void>;
  leave(): Promise<void>;
  toggleMute(): Promise<void>;
  toggleDeafen(): Promise<void>;
  startScreenShare?: (quality?: ShareQuality) => Promise<void>;
  stopScreenShare?: () => Promise<void>;
  toggleScreenShare?: (quality?: ShareQuality) => Promise<void>;
}

export interface CallDeps {
  me(): string | undefined;
  request(route: CallRoute, channelId: number): Promise<{ call: CallInfo | null }>;
  voice: VoiceLike;
  /** 화면에 보일 한 줄 알림 */
  notify?(text: string, tone?: 'info' | 'err'): void;
  now?(): number;
}

/** 벨이 울리는 시간(서버와 같다). 접속이 끊겨 끝을 못 받았어도 이 시간이 지나면 벨을 멈춘다 */
export const RING_MS = 45_000;

export const END_TEXT: Record<CallEndReason, string> = {
  ended: '통화가 끝났습니다.',
  declined: '상대가 통화를 거절했습니다.',
  missed: '상대가 받지 않았습니다.',
  canceled: '통화가 취소되었습니다.',
};

export function callErrorText(e: unknown): string {
  // 옛 메신저 서버에는 통화 경로가 없다(404 not_found)
  if (isChatError(e) && e.status === 404 && /없는 경로|route|not found/i.test(e.message)) {
    return '메신저 서버를 업데이트해야 통화를 쓸 수 있습니다.';
  }
  const r = errorReason(e);
  if (r === 'voice_unavailable') return '이 서버에는 음성 기능이 아직 켜져 있지 않습니다.';
  if (r === 'call_not_found') return '통화가 이미 끝났습니다.';
  if (r === 'no_one_to_call') return '통화할 상대가 없습니다.';
  return errorText(e) || '통화를 처리하지 못했습니다.';
}

export interface CallsState {
  /** 채널별 진행 중인 통화(서버가 알린 것) */
  calls: Record<number, CallInfo>;
  /** 내가 거절했거나 닫은 수신 통화 ID */
  dismissed: string[];
  /** 내가 건 통화의 채널(받기 전) */
  outgoing: number | null;
  /** 처리 중인 일(버튼 막기) */
  busy: boolean;
}

const initial: CallsState = { calls: {}, dismissed: [], outgoing: null, busy: false };

export class CallManager {
  private state: CallsState = initial;
  private listeners = new Set<() => void>();
  private stopVoice: () => void;
  private lastVoiceChannel: number | null = null;

  constructor(private deps: CallDeps) {
    this.stopVoice = deps.voice.subscribe(() => this.onVoice());
    this.lastVoiceChannel = this.activeVoiceChannel();
  }

  get = (): CallsState => this.state;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private set(patch: Partial<CallsState>): void {
    this.state = { ...this.state, ...patch };
    for (const f of this.listeners) f();
  }
  /** 화면 알림을 붙인다. 떼는 함수를 돌려준다 */
  setNotify(fn: CallDeps['notify']): () => void {
    this.deps.notify = fn;
    return () => { if (this.deps.notify === fn) this.deps.notify = undefined; };
  }
  note(text: string): void {
    this.deps.notify?.(text);
  }
  dispose(): void {
    this.stopVoice();
    this.listeners.clear();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private activeVoiceChannel(): number | null {
    const v = this.deps.voice.get();
    return v.phase === 'idle' || v.phase === 'error' ? null : v.channelId;
  }

  /** 서버의 call.state 프레임 */
  onCallState(channelId: number, call: CallInfo | null, reason: CallEndReason | null): void {
    const calls = { ...this.state.calls };
    const prev = calls[channelId];
    if (call) calls[channelId] = call;
    else delete calls[channelId];
    const patch: Partial<CallsState> = { calls };
    if (!call) {
      const mine = this.state.outgoing === channelId || this.activeVoiceChannel() === channelId;
      if (this.state.outgoing === channelId) patch.outgoing = null;
      if (prev) patch.dismissed = this.state.dismissed.filter((d) => d !== prev.id);
      if (mine && this.activeVoiceChannel() === channelId) void this.deps.voice.leave();
      if (mine && reason && reason !== 'ended') this.deps.notify?.(END_TEXT[reason]);
    } else if (call.state === 'active' && this.state.outgoing === channelId) {
      patch.outgoing = null;
    }
    this.set(patch);
  }

  /** 지금 울리는 통화(내가 받을 차례). 여럿이면 먼저 온 것 */
  incoming(): CallInfo | null {
    const me = this.deps.me();
    if (!me) return null;
    const inVoice = this.activeVoiceChannel();
    const now = this.now();
    const list = Object.values(this.state.calls).filter((c) => {
      if (c.caller_id === me || !c.invited_ids.includes(me) || c.declined_ids.includes(me)) return false;
      if (this.state.dismissed.includes(c.id) || inVoice === c.channel_id) return false;
      // 1:1 통화가 이미 연결됐으면 내 다른 PC가 받은 것이다
      if (c.state === 'active' && c.invited_ids.length === 1) return false;
      return now - Date.parse(c.started_at) < RING_MS;
    });
    list.sort((a, b) => a.started_at.localeCompare(b.started_at));
    return list[0] ?? null;
  }

  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    this.set({ busy: true });
    try {
      return await fn();
    } catch (e) {
      this.deps.notify?.(callErrorText(e), 'err');
      return undefined;
    } finally {
      this.set({ busy: false });
    }
  }

  /** 걸기: 신호를 보내고 바로 음성 방에 들어가 기다린다 */
  async start(channelId: number): Promise<void> {
    await this.run(async () => {
      const r = await this.deps.request('callStart', channelId);
      if (!r.call) return;
      this.onCallState(channelId, r.call, null);
      if (r.call.state === 'ringing' && r.call.caller_id === this.deps.me()) this.set({ outgoing: channelId });
      await this.deps.voice.join(channelId);
    });
  }

  async answer(channelId: number): Promise<void> {
    await this.run(async () => {
      const call = this.state.calls[channelId];
      if (call) this.set({ dismissed: [...this.state.dismissed, call.id] });
      const r = await this.deps.request('callAnswer', channelId);
      if (r.call) this.onCallState(channelId, r.call, null);
      await this.deps.voice.join(channelId);
    });
  }

  async decline(channelId: number): Promise<void> {
    const call = this.state.calls[channelId];
    if (call) this.set({ dismissed: [...this.state.dismissed, call.id] });
    await this.deps.request('callDecline', channelId).catch(() => {});
  }

  /** 끊기(통화 창·음성 막대의 나가기). DM 통화면 서버에도 알린다 */
  async hangup(): Promise<void> {
    const ch = this.state.outgoing ?? this.activeVoiceChannel();
    const isCall = ch !== null && !!this.state.calls[ch];
    if (this.state.outgoing !== null) this.set({ outgoing: null });
    await this.deps.voice.leave();
    if (isCall && ch !== null) await this.deps.request('callEnd', ch).catch(() => {});
  }

  /** 음성 막대 등에서 음성 연결을 끊으면 진행 중인 DM 통화도 끝낸다 */
  private onVoice(): void {
    const cur = this.activeVoiceChannel();
    const was = this.lastVoiceChannel;
    this.lastVoiceChannel = cur;
    if (was !== null && cur !== was && this.state.calls[was]) {
      if (this.state.outgoing === was) this.set({ outgoing: null });
      void this.deps.request('callEnd', was).catch(() => {});
    }
    // 연결 실패: 건 통화를 거둔다
    const v = this.deps.voice.get();
    if (v.phase === 'error' && v.channelId !== null && this.state.outgoing === v.channelId) {
      const ch = v.channelId;
      this.set({ outgoing: null });
      void this.deps.request('callEnd', ch).catch(() => {});
    }
    for (const f of this.listeners) f();
  }
}

// ── 통화 창에 보낼 내용 ─────────────────────────────

export interface CallPerson {
  id: string;
  name: string;
  me: boolean;
  speaking: boolean;
  /** 내 PC에서 이 사람 음량 %(0~200, 0.7.2) */
  volume?: number;
  /** 내 PC에서 이 사람을 음소거함(0.7.2) */
  userMuted?: boolean;
  /** 스스로 마이크·헤드셋을 끔(나 포함) */
  micOff?: boolean;
  deafened?: boolean;
  /** 공유 소리(목소리와 따로). 소리와 함께 공유하는 중일 때만 있다 */
  stream?: { volume: number; muted: boolean };
  /** 화면을 공유하는 중(0.7.2) */
  sharing?: boolean;
}

/** 통화 창의 화면 공유 미리보기 하나(0.7.2). 영상은 본 창이 call://frame으로 그림을 보낸다 */
export interface CallScreen {
  id: string;
  name: string;
  local: boolean;
  /** 보기 중지한 화면 */
  stopped?: boolean;
}

/** 통화 창 빠른 설정(0.7.2): voice/prefs의 일부와 장치 목록 */
export interface CallAudio {
  inputVolume: number;
  outputVolume: number;
  inputDeviceId: string;
  outputDeviceId: string;
  inputs: { deviceId: string; label: string }[];
  outputs: { deviceId: string; label: string }[];
}

export const NO_AUDIO: CallAudio = { inputVolume: 100, outputVolume: 100, inputDeviceId: '', outputDeviceId: '', inputs: [], outputs: [] };

export interface CallWindowView {
  /** none: 숨김, incoming: 수신 창, float: 플로팅 막대 */
  mode: 'none' | 'incoming' | 'float';
  /** 음성 채널이면 room, DM 통화면 call */
  kind: 'room' | 'call';
  channelId: number | null;
  title: string;
  /** 연결 중·전화 거는 중·통화 중 같은 한 줄 */
  status: string;
  /** 통화 시간을 셀 기준(ms). 없으면 시계를 보이지 않는다 */
  since: number | null;
  people: CallPerson[];
  muted: boolean;
  deafened: boolean;
  /** 화면 공유 버튼: (A)의 함수가 있고 서버가 허락할 때만. quality는 지난번에 고른 화질 */
  screen: { available: boolean; on: boolean; quality: ShareQuality };
  busy: boolean;
  collapsed: boolean;
  hideWhenFocused: boolean;
  /** 그룹 통화 수신: 함께 받는 사람 수 */
  groupSize: number;
  openPath: string | null;
  /** 0.7.2: 화면 공유 미리보기, 빠른 설정, 연결 지연(ms) */
  screens: CallScreen[];
  audio: CallAudio;
  latencyMs: number | null;
}

export interface ViewInput {
  calls: CallsState;
  incoming: CallInfo | null;
  voice: VoiceState;
  /** (A)가 화면 공유 함수를 더했는가 */
  screenFn: boolean;
  me: string | undefined;
  names: Record<string, string>;
  /** 채널 이름(DM이면 상대 이름) */
  channelName(channelId: number): string;
  /** 음성 방에 지금 있는 사람(서버가 알린 목록) */
  voiceUsers(channelId: number): string[];
  prefs: FloatPrefs;
  /** 본 창이 앞에 있는가 */
  mainFocused: boolean;
  /** 화면 공유를 전체화면으로 보는 중(항상 위인 플로팅 막대가 영상을 가리지 않게 숨긴다) */
  watchingFull?: boolean;
  /** 0.7.2: 음량·장치(없으면 기본값), 사람별 음량, 연결 지연 */
  audio?: CallAudio;
  userVolume?(userId: string): { volume: number; muted: boolean };
  streamVolume?(userId: string): { volume: number; muted: boolean };
  latencyMs?: number | null;
  shareQuality?: ShareQuality;
}

export interface FloatPrefs {
  collapsed: boolean;
  hideWhenFocused: boolean;
}

const PHASE: Record<VoiceState['phase'], string> = {
  idle: '', connecting: '연결 중…', connected: '연결됨', reconnecting: '다시 연결하는 중…', error: '연결 실패',
};

export const hiddenView = (prefs: FloatPrefs): CallWindowView => ({
  mode: 'none', kind: 'room', channelId: null, title: '', status: '', since: null, people: [], muted: false, deafened: false,
  screen: { available: false, on: false, quality: DEFAULT_SHARE_QUALITY }, busy: false, collapsed: prefs.collapsed, hideWhenFocused: prefs.hideWhenFocused, groupSize: 0, openPath: null,
  screens: [], audio: NO_AUDIO, latencyMs: null,
});

export function callWindowView(i: ViewInput): CallWindowView {
  const base = hiddenView(i.prefs);
  const name = (u: string) => i.names[u] ?? '알 수 없음';
  if (i.incoming) {
    const c = i.incoming;
    return {
      ...base,
      mode: 'incoming',
      kind: 'call',
      channelId: c.channel_id,
      title: c.invited_ids.length > 1 ? i.channelName(c.channel_id) : name(c.caller_id),
      status: c.invited_ids.length > 1 ? `${name(c.caller_id)}님이 그룹 통화를 겁니다` : '음성 통화가 왔습니다',
      people: [{ id: c.caller_id, name: name(c.caller_id), me: false, speaking: false }],
      groupSize: c.invited_ids.length + 1,
      busy: i.calls.busy,
      openPath: `/chat/c/${c.channel_id}`,
    };
  }
  const v = i.voice;
  const ch = v.phase === 'idle' ? i.calls.outgoing : v.channelId;
  if (ch === null) return base;
  const call = i.calls.calls[ch] ?? null;
  const outgoing = i.calls.outgoing === ch && call?.state !== 'active';
  // 본 창이 앞에 있으면 숨김(설정). 수신 창은 늘 보인다
  if (i.watchingFull || (i.prefs.hideWhenFocused && i.mainFocused)) return base;
  const here = i.voiceUsers(ch);
  const ids = [...here];
  if (i.me && v.channelId === ch && v.phase === 'connected' && !ids.includes(i.me)) ids.unshift(i.me);
  const ordered = i.me && ids.includes(i.me) ? [i.me, ...ids.filter((u) => u !== i.me)] : ids;
  const anyScreen = v as VoiceState & { screenSharing?: boolean; canScreenShare?: boolean };
  let status = v.phase === 'error' ? v.error ?? PHASE.error : PHASE[v.phase];
  if (call && outgoing) status = '전화 거는 중…';
  else if (call && v.phase === 'connected') status = '통화 중';
  else if (!call && v.phase === 'connected') status = '음성 채널';
  const since = call?.answered_at && v.phase === 'connected' ? Date.parse(call.answered_at) : null;
  return {
    ...base,
    mode: 'float',
    kind: call ? 'call' : 'room',
    channelId: ch,
    title: i.channelName(ch),
    status,
    since,
    people: ordered.map((u) => {
      const uv = u === i.me ? undefined : i.userVolume?.(u);
      const off = v.channelId !== ch || v.phase !== 'connected' ? undefined : u === i.me ? v : v.peers[u];
      const st = u !== i.me && v.channelId === ch && (v.screens ?? []).some((x) => x.identity === u && x.hasAudio) ? i.streamVolume?.(u) : undefined;
      return {
        id: u, name: name(u), me: u === i.me, speaking: v.channelId === ch && v.speaking.includes(u),
        ...(uv ? { volume: uv.volume, userMuted: uv.muted } : {}),
        ...(off?.muted || off?.deafened ? { micOff: true, deafened: off.deafened } : {}),
        ...(st ? { stream: { volume: st.volume, muted: st.muted } } : {}),
        sharing: v.channelId === ch && (v.screens ?? []).some((x) => x.identity === u),
      };
    }),
    screens: v.channelId === ch ? (v.screens ?? []).map((x) => ({ id: x.id, name: name(x.identity), local: x.local, ...(x.stopped ? { stopped: true } : {}) })) : [],
    audio: i.audio ?? NO_AUDIO,
    latencyMs: v.phase === 'connected' ? i.latencyMs ?? null : null,
    muted: v.muted,
    deafened: v.deafened,
    screen: { available: i.screenFn && !!anyScreen.canScreenShare, on: !!anyScreen.screenSharing, quality: i.shareQuality ?? DEFAULT_SHARE_QUALITY },
    busy: i.calls.busy,
    openPath: `/chat/c/${ch}`,
  };
}

// ── 플로팅 막대 설정(이 PC) ─────────────────────────
const PREFS_KEY = 'folio.call.float';
export const DEFAULT_FLOAT: FloatPrefs = { collapsed: false, hideWhenFocused: false };

export function readFloatPrefs(): FloatPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<FloatPrefs> | null;
    return { collapsed: raw?.collapsed === true, hideWhenFocused: raw?.hideWhenFocused === true };
  } catch {
    return DEFAULT_FLOAT;
  }
}

export function saveFloatPrefs(p: FloatPrefs): void {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* 기억하지 못해도 동작 */ }
}

// ── 통화 창 ↔ 본 창 이벤트 ──────────────────────────
export const CALL_STATE_EVENT = 'call://state';
export const CALL_ACTION_EVENT = 'call://action';
/** 화면 공유 그림(0.7.2): 본 창이 영상을 JPEG로 줄여 보낸다 */
export const CALL_FRAME_EVENT = 'call://frame';
export interface CallFrame { id: string; url: string; big: boolean }
/** 빠른 설정에서 바꿀 수 있는 값 */
export type AudioPatch = Partial<Pick<CallAudio, 'inputVolume' | 'outputVolume' | 'inputDeviceId' | 'outputDeviceId'>>;
export type CallAction =
  | { type: 'hello' }
  | { type: 'answer' | 'decline'; channelId: number }
  /** 화면 공유 켜고 끄기. 켤 때 고른 화질을 함께 보낸다 */
  | { type: 'screen'; quality?: ShareQuality }
  | { type: 'hangup' | 'mute' | 'deafen' | 'open' | 'collapse' | 'hideWhenFocused' | 'settings' }
  /** 크게 볼 화면(null이면 크게 보기를 끔). 본 창이 그 화면만 자주·크게 그린다 */
  | { type: 'watch'; id: string | null }
  /** 팝업창으로 빼기, 전체화면으로 보기, 보기 중지한 화면 다시 보기 */
  | { type: 'popout' | 'fullscreen' | 'resume'; id: string }
  | { type: 'audio'; patch: AudioPatch }
  /** 사람별 목소리, 공유 소리 */
  | { type: 'userVolume' | 'streamVolume'; userId: string; volume?: number; muted?: boolean };

const vol = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 200;
const dev = (s: unknown) => typeof s === 'string' && s.length <= 256;
const shortId = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 128;

export function isCallAction(x: unknown): x is CallAction {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  const t = o.type;
  if (t === 'answer' || t === 'decline') return Number.isSafeInteger(o.channelId);
  if (t === 'screen') return o.quality === undefined || isShareQuality(o.quality);
  if (t === 'watch') return o.id === null || shortId(o.id);
  if (t === 'popout' || t === 'fullscreen' || t === 'resume') return shortId(o.id);
  if (t === 'userVolume' || t === 'streamVolume') return shortId(o.userId) && (o.volume === undefined || vol(o.volume)) && (o.muted === undefined || typeof o.muted === 'boolean');
  if (t === 'audio') {
    const p = o.patch as Record<string, unknown> | null;
    if (!p || typeof p !== 'object') return false;
    const keys = Object.keys(p);
    return keys.length > 0 && keys.every((k) => (k === 'inputVolume' || k === 'outputVolume' ? vol(p[k]) : (k === 'inputDeviceId' || k === 'outputDeviceId') && dev(p[k])));
  }
  return ['hello', 'hangup', 'mute', 'deafen', 'open', 'collapse', 'hideWhenFocused', 'settings'].includes(t as string);
}

/** 지연 시간 표시(통화 창·음성 막대의 신호 아이콘 풍선) */
export function latencyText(ms: number | null): string {
  if (ms === null) return '연결 품질을 재는 중';
  const q = ms < 80 ? '좋음' : ms < 200 ? '보통' : '나쁨';
  return `연결 품질 ${q} · 지연 ${Math.round(ms)}ms`;
}
export function latencyLevel(ms: number | null): 'good' | 'fair' | 'poor' | 'unknown' {
  if (ms === null) return 'unknown';
  return ms < 80 ? 'good' : ms < 200 ? 'fair' : 'poor';
}
