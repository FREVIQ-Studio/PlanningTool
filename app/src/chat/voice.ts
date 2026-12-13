// 음성 채널 클라이언트 (selfhost-voice-design 4.3, 0.7.x 음성 고도화).
// - 한 번에 한 채널. 다른 음성 채널에 참여하면 옮겨 간다.
// - 입장 토큰은 메신저 서버(voiceJoin)가 준다. 신호는 로컬 중계(ws://127.0.0.1:<포트>/<비밀>/rtc)로, 음성 UDP는 WebRTC가 서버로 바로.
// - 마이크 끄기, 헤드셋 끄기(듣기도 끄고 마이크도 끈다), 나가기. 말하는 사람 표시.
// - 음량·장치·입력 감도·푸시투톡은 voice/prefs(이 PC 설정)를 따른다. 사람별 음량·음소거도 이 PC에만.
// - 화면 공유(창 또는 화면 전체, 가능하면 소리 포함). 서버 토큰이 화면 공유를 허락할 때만(메신저 서버 0.2.0 다음 판부터).
// - React 밖에 두어 시험할 수 있게 한다. 화면은 useVoice로 상태를 읽는다. DM 통화도 이 클라이언트를 쓴다.
import { useSyncExternalStore } from 'react';
import type { ChatController } from './controller';
import { chat, errorReason, errorText } from './transport';
import { effectiveStreamVolume, effectiveVolume, getStreamVolume, getUserVolume, getVoicePrefs, setVoicePrefs, subscribeVoicePrefs } from '../voice/prefs';
import { playVoiceSound, type VoiceSound } from '../voice/sounds';
import { startPtt } from '../voice/ptt';
import { startToggleKeys, type VoiceToggle } from '../voice/toggleKeys';
import { MicPipeline } from '../voice/micPipeline';
import { captureVideo, publishVideo, sharePreset, type ShareQuality } from '../voice/shareQuality';

export type VoicePhase = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

/** 보이는 화면 공유 하나(내 것 포함) */
export interface ScreenShare {
  /** 트랙 id */
  id: string;
  /** 공유하는 사람(사용자 id) */
  identity: string;
  local: boolean;
  /** 방송 소리가 함께 오는가 */
  hasAudio: boolean;
  /** 보기 중지한 화면. 영상·소리를 받지 않는다(setWatching으로 다시 본다) */
  stopped?: boolean;
  attach(el: HTMLVideoElement): void;
  detach(el: HTMLVideoElement): void;
}

/** 다른 참여자가 스스로 끈 것 */
export interface PeerVoice {
  muted: boolean;
  /** 헤드셋 끔. 옛 앱이나 옛 서버에서는 알 수 없어 마이크 끔으로만 보인다 */
  deafened: boolean;
}

export interface VoiceState {
  channelId: number | null;
  phase: VoicePhase;
  muted: boolean;
  deafened: boolean;
  /** 지금 말하는 사람(나 포함) */
  speaking: string[];
  error: string | null;
  /** 내가 화면을 공유하는 중 */
  screenSharing: boolean;
  /** 연결됐고 서버가 화면 공유를 허락한다 */
  canScreenShare: boolean;
  /** 지금 보이는 화면 공유들 */
  screens: ScreenShare[];
  /** 푸시투톡 키를 누르는 중 */
  pttHeld: boolean;
  /** 마이크나 헤드셋을 끈 다른 참여자(사용자 id) */
  peers: Record<string, PeerVoice>;
}

export const idleVoice: VoiceState = {
  channelId: null, phase: 'idle', muted: false, deafened: false, speaking: [], error: null,
  screenSharing: false, canScreenShare: false, screens: [], pttHeld: false, peers: {},
};

/** livekit-client에서 쓰는 만큼만(시험에서 가짜로 바꾼다). ?가 붙은 것은 없어도 된다 */
export interface RoomLike {
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void> | void;
  setMicEnabled(on: boolean): Promise<void>;
  /** 받은 소리 끄기(헤드셋 끄기). 서버가 허락하면 다른 사람에게도 알린다 */
  setOutputMuted(muted: boolean): void;
  /** 사람별 음량(0~4)을 정하는 함수(목소리, 공유 소리). 바뀌면 다시 부른다 */
  setVolumes?(voice: (identity: string) => number, stream: (identity: string) => number): void;
  setOutputDevice?(deviceId: string): Promise<void>;
  /** 푸시투톡: false면 마이크 소리를 보내지 않는다 */
  setTalk?(open: boolean): void;
  setScreenShare?(on: boolean, quality?: ShareQuality): Promise<void>;
  /** 다른 사람 화면 보기 중지·다시 보기 */
  setWatching?(shareId: string, on: boolean): void;
  /** 연결 지연(왕복, ms). 잴 수 없으면 null (0.7.2, 통화 창·음성 막대의 신호 아이콘) */
  latency?(): Promise<number | null>;
  on(handlers: {
    speaking(ids: string[]): void;
    reconnecting(): void;
    reconnected(): void;
    disconnected(reason: string | null): void;
    screens?(list: ScreenShare[]): void;
    /** 다른 참여자의 마이크·헤드셋 끔이 바뀜(끈 사람만) */
    peers?(peers: Record<string, PeerVoice>): void;
    /** 내 화면 공유가 끝남(Windows 공유 중지 단추 등) */
    screenShareEnded?(): void;
    participantJoined?(identity: string): void;
    participantLeft?(identity: string): void;
  }): void;
}

export interface VoiceDeps {
  relay(): Promise<{ ws_base: string }>;
  join(channelId: number): Promise<{ token: string }>;
  createRoom(): Promise<RoomLike>;
  /** 효과음(시험에서는 없다) */
  sound?(kind: VoiceSound): void;
  /** 푸시투톡 키 잡기(시험에서는 없다). 끄는 함수를 돌려준다 */
  ptt?(onHeld: (held: boolean) => void, onError: (msg: string) => void): () => void;
  /** 마이크·헤드셋 끄기 단축키 잡기(시험에서는 없다) */
  toggleKeys?(onToggle: (which: VoiceToggle) => void, onError: (msg: string | null) => void): () => void;
}

export function voiceErrorText(e: unknown): string {
  const r = errorReason(e);
  if (r === 'voice_unavailable') return '이 서버에는 음성 기능이 아직 켜져 있지 않습니다.';
  if (r === 'not_member') return '채널에 먼저 참여하세요.';
  const msg = e instanceof Error ? e.message : '';
  if (/Permission|NotAllowed|getUserMedia|device/i.test(msg)) return '마이크를 쓸 수 없습니다. Windows 설정 → 개인 정보 → 마이크에서 앱 접근을 켜 주세요.';
  if (/could not establish|pc connection|ICE|negotiation|timeout/i.test(msg)) return '음성 서버에 연결하지 못했습니다. 이 네트워크에서는 음성 연결(UDP 7882, TCP 7881)이 막혀 있을 수 있습니다.';
  return errorText(e) || msg || '음성 연결에 실패했습니다.';
}

/** 입장 토큰이 화면 공유를 허락하는가(서명은 확인하지 않는다. 버튼을 보일지만 정한다) */
export function tokenAllowsScreenShare(token: string): boolean {
  try {
    const part = token.split('.')[1] ?? '';
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    const claims = JSON.parse(json) as { video?: { canPublish?: boolean; canPublishSources?: unknown } };
    const v = claims.video;
    if (!v || v.canPublish === false) return false;
    if (!Array.isArray(v.canPublishSources)) return true;
    return v.canPublishSources.includes('screen_share');
  } catch {
    return false;
  }
}

/** 사용자가 공유 창을 닫은 것(오류로 보이지 않는다) */
const cancelled = (e: unknown) => e instanceof Error && /NotAllowed|AbortError|Permission denied|cancel/i.test(`${e.name} ${e.message}`);

export class VoiceClient {
  private state: VoiceState = idleVoice;
  private listeners = new Set<() => void>();
  private room: RoomLike | null = null;
  /** 동시에 두 번 누를 때 나중 것만 남긴다 */
  private gen = 0;
  private stopPtt: (() => void) | null = null;
  private stopKeys: (() => void) | null = null;
  private stopPrefs: (() => void) | null = null;

  constructor(private deps: VoiceDeps) {}

  get = (): VoiceState => this.state;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private set(patch: Partial<VoiceState>): void {
    this.state = { ...this.state, ...patch };
    for (const f of this.listeners) f();
  }
  private sound(k: VoiceSound): void {
    this.deps.sound?.(k);
  }

  /** 사람 한 명의 실제 음량(설정·사람별 값·헤드셋 끄기) */
  volumeOf = (identity: string): number => effectiveVolume(getVoicePrefs(), getUserVolume(identity), this.state.deafened);

  /** 그 사람 공유 소리의 실제 음량 */
  streamVolumeOf = (identity: string): number => effectiveStreamVolume(getVoicePrefs(), getUserVolume(identity), getStreamVolume(identity), this.state.deafened);

  /** 설정(음량·장치·말하기 방식)이 바뀌면 방에 반영한다 */
  private applyPrefs(): void {
    const r = this.room;
    if (!r) return;
    r.setVolumes?.(this.volumeOf, this.streamVolumeOf);
    r.setTalk?.(getVoicePrefs().talkMode !== 'ptt' || this.state.pttHeld);
  }

  async join(channelId: number): Promise<void> {
    if (this.state.channelId === channelId && (this.state.phase === 'connected' || this.state.phase === 'connecting')) return;
    const my = ++this.gen;
    await this.dropRoom();
    this.set({ channelId, phase: 'connecting', speaking: [], error: null, screens: [], screenSharing: false, canScreenShare: false, pttHeld: false, peers: {} });
    let room: RoomLike | null = null;
    try {
      const [{ ws_base }, { token }] = await Promise.all([this.deps.relay(), this.deps.join(channelId)]);
      room = await this.deps.createRoom();
      if (my !== this.gen) return;
      room.on({
        speaking: (ids) => { if (my === this.gen) this.set({ speaking: ids }); },
        reconnecting: () => { if (my === this.gen) this.set({ phase: 'reconnecting' }); },
        reconnected: () => { if (my === this.gen) this.set({ phase: 'connected' }); },
        disconnected: (reason) => {
          if (my !== this.gen) return;
          // 마이크·화면 공유·소리 처리를 정리한다(서버가 끊었어도)
          const gone = this.room;
          this.room = null;
          if (gone) void Promise.resolve(gone.disconnect()).catch(() => {});
          this.stopSession();
          // 채널에서 빠지거나 다른 PC에서 들어가면 서버가 내보낸다
          this.set({ ...idleVoice, muted: this.state.muted, deafened: this.state.deafened, error: reason ? '음성 채널에서 나왔습니다.' : null });
        },
        peers: (peers) => { if (my === this.gen) this.set({ peers }); },
        screens: (list) => { if (my === this.gen) this.set({ screens: list }); },
        screenShareEnded: () => { if (my === this.gen) this.set({ screenSharing: false }); },
        participantJoined: () => { if (my === this.gen && this.state.phase === 'connected') this.sound('join'); },
        participantLeft: () => { if (my === this.gen && this.state.phase === 'connected') this.sound('leave'); },
      });
      this.room = room;
      room.setVolumes?.(this.volumeOf, this.streamVolumeOf);
      const p = getVoicePrefs();
      if (p.outputDeviceId) await room.setOutputDevice?.(p.outputDeviceId).catch(() => {});
      room.setTalk?.(p.talkMode !== 'ptt');
      await room.connect(ws_base, token);
      if (my !== this.gen) { await room.disconnect(); return; }
      if (!this.state.muted && !this.state.deafened) await room.setMicEnabled(true);
      room.setOutputMuted(this.state.deafened);
      this.startSession();
      this.set({ phase: 'connected', canScreenShare: !!room.setScreenShare && tokenAllowsScreenShare(token) });
      this.sound('selfJoin');
    } catch (e) {
      if (my !== this.gen) return;
      if (room) await Promise.resolve(room.disconnect()).catch(() => {});
      this.room = null;
      this.stopSession();
      this.set({ ...idleVoice, muted: this.state.muted, deafened: this.state.deafened, channelId, phase: 'error', error: voiceErrorText(e) });
    }
  }

  /** 연결된 동안: 설정 따라가기, 푸시투톡 */
  private startSession(): void {
    this.stopSession();
    let device = getVoicePrefs().outputDeviceId;
    this.stopPrefs = subscribeVoicePrefs(() => {
      const r = this.room;
      this.applyPrefs();
      const next = getVoicePrefs().outputDeviceId;
      if (next !== device && r?.setOutputDevice) {
        device = next;
        void r.setOutputDevice(next).catch(() => {});
      }
    });
    this.stopPtt = this.deps.ptt?.(
      (held) => { this.set({ pttHeld: held }); this.room?.setTalk?.(getVoicePrefs().talkMode !== 'ptt' || held); },
      (msg) => this.set({ error: msg }),
    ) ?? null;
    this.stopKeys = this.deps.toggleKeys?.(
      (which) => { void (which === 'mute' ? this.toggleMute() : this.toggleDeafen()); },
      (msg) => this.set({ error: msg }),
    ) ?? null;
  }

  private stopSession(): void {
    this.stopPrefs?.();
    this.stopPrefs = null;
    this.stopPtt?.();
    this.stopPtt = null;
    this.stopKeys?.();
    this.stopKeys = null;
  }

  async leave(): Promise<void> {
    const was = this.state.phase === 'connected' || this.state.phase === 'reconnecting';
    this.gen++;
    this.stopSession();
    await this.dropRoom();
    this.set({ ...idleVoice, muted: this.state.muted, deafened: this.state.deafened });
    if (was) this.sound('selfLeave');
  }

  async toggleMute(): Promise<void> {
    const muted = !this.state.muted;
    // 헤드셋 끔 상태에서 마이크를 켜면 헤드셋도 켠다(디스코드와 같다)
    const deafened = muted ? this.state.deafened : false;
    this.set({ muted, deafened });
    if (this.room) {
      this.room.setOutputMuted(deafened);
      this.room.setVolumes?.(this.volumeOf, this.streamVolumeOf);
      this.sound(muted ? 'mute' : 'unmute');
      await this.room.setMicEnabled(!muted && !deafened).catch((e) => this.set({ error: voiceErrorText(e) }));
    }
  }

  async toggleDeafen(): Promise<void> {
    const deafened = !this.state.deafened;
    this.set({ deafened });
    if (this.room) {
      this.room.setOutputMuted(deafened);
      this.room.setVolumes?.(this.volumeOf, this.streamVolumeOf);
      this.sound(deafened ? 'deafen' : 'undeafen');
      await this.room.setMicEnabled(!deafened && !this.state.muted).catch((e) => this.set({ error: voiceErrorText(e) }));
    }
  }

  /** 화면 공유 시작: Windows가 창·화면 고르기를 띄운다. 고르지 않고 닫으면 아무 일도 없다. 화질을 주면 기억하고, 없으면 지난번 것을 쓴다 */
  async startScreenShare(quality?: ShareQuality): Promise<void> {
    const r = this.room;
    if (!r?.setScreenShare || !this.state.canScreenShare || this.state.screenSharing) return;
    if (quality) setVoicePrefs({ shareQuality: quality });
    try {
      await r.setScreenShare(true, getVoicePrefs().shareQuality);
      if (this.room === r) this.set({ screenSharing: true, error: null });
    } catch (e) {
      if (this.room !== r) return;
      this.set({ screenSharing: false, error: cancelled(e) ? null : `화면을 공유하지 못했습니다: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  async stopScreenShare(): Promise<void> {
    const r = this.room;
    this.set({ screenSharing: false });
    if (r?.setScreenShare) await r.setScreenShare(false).catch(() => {});
  }

  /** 다른 사람 화면 보기 중지(on=false)·다시 보기. 멈춘 동안에는 영상과 방송 소리를 받지 않는다 */
  setWatching(shareId: string, on: boolean): void {
    this.room?.setWatching?.(shareId, on);
  }

  /** 연결 지연(왕복, ms). 연결 전이거나 잴 수 없으면 null */
  async latency(): Promise<number | null> {
    if (this.state.phase !== 'connected') return null;
    return (await this.room?.latency?.().catch(() => null)) ?? null;
  }

  async toggleScreenShare(quality?: ShareQuality): Promise<void> {
    if (this.state.screenSharing) await this.stopScreenShare();
    else await this.startScreenShare(quality);
  }

  private async dropRoom(): Promise<void> {
    const r = this.room;
    this.room = null;
    if (r) await Promise.resolve(r.disconnect()).catch(() => {});
  }
}

/** livekit-client로 만든 방(앱에서만 불러온다. 시험은 가짜를 쓴다) */
async function liveKitRoom(): Promise<RoomLike> {
  const lk = await import('livekit-client');
  // 받은 소리는 Web Audio로 섞는다: 사람별 음량을 100%보다 크게 할 수 있고, 스피커를 바꿀 수 있다
  const audioContext = new AudioContext();
  const room = new lk.Room({ adaptiveStream: false, dynacast: false, webAudioMix: { audioContext } });
  const sink = document.createElement('div');
  sink.hidden = true;
  sink.dataset.voiceSink = '';
  document.body.appendChild(sink);
  let deafened = false;
  let resolve: (identity: string) => number = () => 1;
  let resolveStream: (identity: string) => number = () => 1;
  /** 보기 중지한 화면(트랙 sid) */
  const stopped = new Set<string>();
  let mic: MicPipeline | null = null;
  let micTrack: import('livekit-client').LocalAudioTrack | null = null;
  let talk = true;
  let screen: { video: import('livekit-client').LocalVideoTrack; audio: import('livekit-client').LocalAudioTrack | null } | null = null;
  let h: Parameters<RoomLike['on']>[0] | null = null;

  const applyVolume = (p: import('livekit-client').RemoteParticipant) => {
    p.setVolume(deafened ? 0 : resolve(p.identity), lk.Track.Source.Microphone);
    p.setVolume(deafened ? 0 : resolveStream(p.identity), lk.Track.Source.ScreenShareAudio);
  };
  const applyAll = () => { for (const p of room.remoteParticipants.values()) applyVolume(p); };

  // 내용이 같으면 같은 객체를 다시 준다: 다른 사람이 드나들 때마다 영상을 떼었다 붙이면 보던 화면이 깜박인다
  const known = new Map<string, { share: ScreenShare; track: import('livekit-client').VideoTrack | null }>();
  const shareOf = (id: string, identity: string, local: boolean, track: import('livekit-client').VideoTrack | null, hasAudio: boolean): ScreenShare => {
    const old = known.get(id);
    if (old && old.track === track && old.share.hasAudio === hasAudio) return old.share;
    const share: ScreenShare = {
      id, identity, local, hasAudio,
      ...(track ? {} : { stopped: true }),
      attach: (el) => { track?.attach(el); },
      detach: (el) => { track?.detach(el); },
    };
    known.set(id, { share, track });
    return share;
  };
  const emitScreens = () => {
    const out: ScreenShare[] = [];
    const me = room.localParticipant.identity;
    if (screen) out.push(shareOf(screen.video.sid ?? `${me}-screen`, me, true, screen.video, !!screen.audio));
    for (const p of room.remoteParticipants.values()) {
      const pub = p.getTrackPublication(lk.Track.Source.ScreenShare);
      if (!pub) continue;
      const hasAudio = !!p.getTrackPublication(lk.Track.Source.ScreenShareAudio);
      // 다시 보기를 누른 뒤 영상이 올 때까지도 칸을 남겨 둔다
      const waiting = pub.isDesired && known.get(pub.trackSid)?.track === null;
      if (stopped.has(pub.trackSid) || (waiting && !pub.videoTrack)) out.push(shareOf(pub.trackSid, p.identity, false, null, hasAudio));
      else if (pub.isSubscribed && pub.videoTrack) out.push(shareOf(pub.trackSid, p.identity, false, pub.videoTrack, hasAudio));
    }
    for (const id of known.keys()) if (!out.some((s) => s.id === id)) known.delete(id);
    h?.screens?.(out);
  };

  room.on(lk.RoomEvent.TrackSubscribed, (track, _pub, p) => {
    if (track.kind === lk.Track.Kind.Audio) {
      sink.appendChild(track.attach());
      applyVolume(p);
    } else if (track.source === lk.Track.Source.ScreenShare) emitScreens();
  });
  room.on(lk.RoomEvent.TrackUnsubscribed, (track) => {
    for (const el of track.detach()) el.remove();
    if (track.source === lk.Track.Source.ScreenShare) emitScreens();
  });
  room.on(lk.RoomEvent.TrackPublished, () => emitScreens());
  room.on(lk.RoomEvent.TrackUnpublished, () => emitScreens());
  room.on(lk.RoomEvent.ParticipantConnected, (p) => { applyVolume(p); h?.participantJoined?.(p.identity); });
  room.on(lk.RoomEvent.ParticipantDisconnected, (p) => { h?.participantLeft?.(p.identity); emitScreens(); });

  // ── 다른 참여자의 마이크·헤드셋 끔 ──
  // 마이크는 트랙의 음소거로 안다(옛 앱도 된다). 끈 채로 들어온 사람은 마이크 트랙이 아예 없다.
  // 헤드셋은 참여자 속성 deaf=1로 알린다. 서버 토큰이 속성 수정을 허락할 때만 보낸다
  const DEAF = 'deaf';
  /** 막 들어온 사람은 마이크를 올리는 동안 꺼진 것처럼 보이지 않게 잠깐 기다린다 */
  const JOIN_GRACE_MS = 3000;
  const joined = new Map<string, number>();
  let peersSent = '{}';
  const emitPeers = () => {
    const out: Record<string, PeerVoice> = {};
    for (const p of room.remoteParticipants.values()) {
      const pub = p.getTrackPublication(lk.Track.Source.Microphone);
      const deaf = p.attributes[DEAF] === '1';
      const fresh = Date.now() - (joined.get(p.identity) ?? 0) < JOIN_GRACE_MS;
      const muted = deaf || (pub ? pub.isMuted : !fresh);
      if (muted) out[p.identity] = { muted, deafened: deaf };
    }
    const key = JSON.stringify(out);
    if (key === peersSent) return;
    peersSent = key;
    h?.peers?.(out);
  };
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  for (const ev of [lk.RoomEvent.Connected, lk.RoomEvent.Reconnected, lk.RoomEvent.TrackPublished, lk.RoomEvent.TrackUnpublished, lk.RoomEvent.TrackMuted, lk.RoomEvent.TrackUnmuted, lk.RoomEvent.ParticipantAttributesChanged] as const) {
    room.on(ev, () => emitPeers());
  }
  room.on(lk.RoomEvent.ParticipantConnected, (p) => {
    joined.set(p.identity, Date.now());
    clearTimeout(graceTimer);
    graceTimer = setTimeout(emitPeers, JOIN_GRACE_MS + 50);
    emitPeers();
  });
  room.on(lk.RoomEvent.ParticipantDisconnected, (p) => { joined.delete(p.identity); emitPeers(); });
  /** 내 헤드셋 끔을 알린다. 실패해도 음성은 그대로다 */
  const tellDeaf = () => {
    const me = room.localParticipant;
    const want = deafened ? '1' : '';
    if (room.state !== lk.ConnectionState.Connected || !me.permissions?.canUpdateMetadata || (me.attributes[DEAF] ?? '') === want) return;
    void me.setAttributes({ [DEAF]: want }).catch(() => {}).then(() => { if ((deafened ? '1' : '') !== want) tellDeaf(); });
  };
  // 다시 들어간 연결에는 속성이 남아 있지 않을 수 있다
  room.on(lk.RoomEvent.Reconnected, () => tellDeaf());

  const setWatching = (id: string, on: boolean) => {
    for (const p of room.remoteParticipants.values()) {
      const pub = p.getTrackPublication(lk.Track.Source.ScreenShare);
      if (pub?.trackSid !== id) continue;
      if (on) stopped.delete(id);
      else stopped.add(id);
      pub.setSubscribed(on);
      p.getTrackPublication(lk.Track.Source.ScreenShareAudio)?.setSubscribed(on);
      emitScreens();
    }
  };

  const stopScreen = async () => {
    const s = screen;
    screen = null;
    if (!s) return;
    for (const t of [s.video, s.audio]) {
      if (!t) continue;
      await room.localParticipant.unpublishTrack(t, true).catch(() => {});
      t.stop();
    }
    emitScreens();
  };

  return {
    connect: async (url, token) => {
      await room.connect(url, token, { autoSubscribe: true });
      await room.startAudio().catch(() => {});
      await audioContext.resume().catch(() => {});
    },
    disconnect: async () => {
      clearTimeout(graceTimer);
      await stopScreen();
      await room.disconnect();
      mic?.stop();
      mic = null;
      sink.remove();
      void audioContext.close().catch(() => {});
    },
    setMicEnabled: async (on) => {
      if (!on) { await micTrack?.mute(); return; }
      if (!mic) {
        mic = await MicPipeline.create();
        mic.setTalk(talk);
        micTrack = new lk.LocalAudioTrack(mic.track, undefined, true);
        await room.localParticipant.publishTrack(micTrack, { source: lk.Track.Source.Microphone, dtx: true, red: true });
      } else await micTrack?.unmute();
    },
    setOutputMuted: (m) => { deafened = m; applyAll(); tellDeaf(); },
    setVolumes: (voice, stream) => { resolve = voice; resolveStream = stream; applyAll(); },
    setWatching,
    setOutputDevice: async (id) => { await room.switchActiveDevice('audiooutput', id || 'default'); },
    setTalk: (open) => { talk = open; mic?.setTalk(open); },
    setScreenShare: async (on, quality = 'normal') => {
      if (!on) { await stopScreen(); return; }
      if (screen) return;
      const preset = sharePreset(quality);
      // 창이나 화면 전체를 고른다. 화면 전체이면 Windows 소리도 함께 보낼 수 있다(Folio 자신의 소리는 뺀다)
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: captureVideo(preset),
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } as MediaTrackConstraints,
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        systemAudio: 'include',
        restrictOwnAudio: true,
      } as DisplayMediaStreamOptions);
      const v = stream.getVideoTracks()[0];
      if (!v) { for (const t of stream.getTracks()) t.stop(); throw new Error('공유할 화면을 받지 못했습니다'); }
      v.contentHint = preset.contentHint;
      const a = stream.getAudioTracks()[0] ?? null;
      const video = new lk.LocalVideoTrack(v, undefined, true);
      const audio = a ? new lk.LocalAudioTrack(a, undefined, true) : null;
      screen = { video, audio };
      v.addEventListener('ended', () => { void stopScreen().then(() => h?.screenShareEnded?.()); });
      try {
        await room.localParticipant.publishTrack(video, { source: lk.Track.Source.ScreenShare, ...publishVideo(preset) });
        if (audio) await room.localParticipant.publishTrack(audio, { source: lk.Track.Source.ScreenShareAudio, dtx: false, red: false });
      } catch (e) {
        await stopScreen();
        throw e;
      }
      emitScreens();
    },
    latency: async () => {
      // 미디어 연결의 왕복 시간(ICE 후보 쌍). 마이크 트랙이 없으면 받는 소리 트랙으로 잰다
      const tracks: { getRTCStatsReport(): Promise<RTCStatsReport | undefined> }[] = [];
      if (micTrack) tracks.push(micTrack);
      for (const p of room.remoteParticipants.values()) for (const pub of p.audioTrackPublications.values()) if (pub.track) tracks.push(pub.track);
      for (const t of tracks.slice(0, 3)) {
        const rep = await t.getRTCStatsReport().catch(() => undefined);
        let best: number | null = null;
        rep?.forEach((st: { type?: string; state?: string; currentRoundTripTime?: number; nominated?: boolean }) => {
          if (st.type === 'candidate-pair' && st.state === 'succeeded' && typeof st.currentRoundTripTime === 'number' && (st.nominated || best === null)) best = st.currentRoundTripTime * 1000;
        });
        if (best !== null) return best;
      }
      return null;
    },
    on: (x) => {
      h = x;
      room.on(lk.RoomEvent.ActiveSpeakersChanged, (ps) => x.speaking(ps.map((p) => p.identity)));
      room.on(lk.RoomEvent.Reconnecting, () => x.reconnecting());
      room.on(lk.RoomEvent.Reconnected, () => x.reconnected());
      room.on(lk.RoomEvent.Disconnected, (reason) => x.disconnected(reason == null || reason === lk.DisconnectReason.CLIENT_INITIATED ? null : String(reason)));
    },
  };
}

let shared: VoiceClient | null = null;

/** 앱 하나에 하나. 채널에 참여하지 않았으면 먼저 참여한다 */
export function voiceClient(ctl: ChatController): VoiceClient {
  if (!shared) {
    shared = new VoiceClient({
      relay: () => chat.relay(),
      join: async (channelId) => {
        const c = ctl.store.get().channels[channelId];
        if (!c?.me) await ctl.join(channelId);
        return chat.request('voiceJoin', { params: { channel_id: channelId } });
      },
      createRoom: liveKitRoom,
      sound: playVoiceSound,
      ptt: startPtt,
      toggleKeys: startToggleKeys,
    });
    window.addEventListener('beforeunload', () => { void shared?.leave(); });
  }
  return shared;
}

export function useVoice(v: VoiceClient): VoiceState {
  return useSyncExternalStore(v.subscribe, v.get, v.get);
}
