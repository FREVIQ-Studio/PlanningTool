// 음성 채널 클라이언트 (selfhost-voice-design 4.3).
// - 한 번에 한 채널. 다른 음성 채널에 참여하면 옮겨 간다.
// - 입장 토큰은 메신저 서버(voiceJoin)가 준다. 신호는 로컬 중계(ws://127.0.0.1:<포트>/<비밀>/rtc)로, 음성 UDP는 WebRTC가 서버로 바로.
// - 마이크 끄기, 소리 끄기(듣기도 끄고 마이크도 끈다), 나가기. 말하는 사람 표시.
// - React 밖에 두어 시험할 수 있게 한다. 화면은 useVoice로 상태를 읽는다.
import { useSyncExternalStore } from 'react';
import type { ChatController } from './controller';
import { chat, errorReason, errorText } from './transport';

export type VoicePhase = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface VoiceState {
  channelId: number | null;
  phase: VoicePhase;
  muted: boolean;
  deafened: boolean;
  /** 지금 말하는 사람(나 포함) */
  speaking: string[];
  error: string | null;
}

export const idleVoice: VoiceState = { channelId: null, phase: 'idle', muted: false, deafened: false, speaking: [], error: null };

/** livekit-client에서 쓰는 만큼만(시험에서 가짜로 바꾼다) */
export interface RoomLike {
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void> | void;
  setMicEnabled(on: boolean): Promise<void>;
  /** 받은 소리 크기(0 또는 1) */
  setOutputMuted(muted: boolean): void;
  on(handlers: {
    speaking(ids: string[]): void;
    reconnecting(): void;
    reconnected(): void;
    disconnected(reason: string | null): void;
  }): void;
}

export interface VoiceDeps {
  relay(): Promise<{ ws_base: string }>;
  join(channelId: number): Promise<{ token: string }>;
  createRoom(): Promise<RoomLike>;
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

export class VoiceClient {
  private state: VoiceState = idleVoice;
  private listeners = new Set<() => void>();
  private room: RoomLike | null = null;
  /** 동시에 두 번 누를 때 나중 것만 남긴다 */
  private gen = 0;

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

  async join(channelId: number): Promise<void> {
    if (this.state.channelId === channelId && (this.state.phase === 'connected' || this.state.phase === 'connecting')) return;
    const my = ++this.gen;
    await this.dropRoom();
    this.set({ channelId, phase: 'connecting', speaking: [], error: null });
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
          this.room = null;
          // 채널에서 빠지거나 다른 PC에서 들어가면 서버가 내보낸다
          this.set({ ...idleVoice, muted: this.state.muted, error: reason ? '음성 채널에서 나왔습니다.' : null });
        },
      });
      this.room = room;
      await room.connect(ws_base, token);
      if (my !== this.gen) { await room.disconnect(); return; }
      if (!this.state.muted && !this.state.deafened) await room.setMicEnabled(true);
      room.setOutputMuted(this.state.deafened);
      this.set({ phase: 'connected' });
    } catch (e) {
      if (my !== this.gen) return;
      if (room) await Promise.resolve(room.disconnect()).catch(() => {});
      this.room = null;
      this.set({ ...idleVoice, muted: this.state.muted, channelId, phase: 'error', error: voiceErrorText(e) });
    }
  }

  async leave(): Promise<void> {
    this.gen++;
    await this.dropRoom();
    this.set({ ...idleVoice, muted: this.state.muted });
  }

  async toggleMute(): Promise<void> {
    const muted = !this.state.muted;
    // 소리 끔 상태에서 마이크를 켜면 소리도 켠다(디스코드와 같다)
    const deafened = muted ? this.state.deafened : false;
    this.set({ muted, deafened });
    if (this.room) {
      this.room.setOutputMuted(deafened);
      await this.room.setMicEnabled(!muted && !deafened).catch((e) => this.set({ error: voiceErrorText(e) }));
    }
  }

  async toggleDeafen(): Promise<void> {
    const deafened = !this.state.deafened;
    this.set({ deafened });
    if (this.room) {
      this.room.setOutputMuted(deafened);
      await this.room.setMicEnabled(!deafened && !this.state.muted).catch((e) => this.set({ error: voiceErrorText(e) }));
    }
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
  const room = new lk.Room({
    adaptiveStream: false,
    dynacast: false,
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const sink = document.createElement('div');
  sink.hidden = true;
  sink.dataset.voiceSink = '';
  document.body.appendChild(sink);
  let outputMuted = false;
  const apply = (el: HTMLMediaElement) => { el.muted = outputMuted; };
  room.on(lk.RoomEvent.TrackSubscribed, (track) => {
    if (track.kind !== lk.Track.Kind.Audio) return;
    const el = track.attach();
    apply(el);
    sink.appendChild(el);
  });
  room.on(lk.RoomEvent.TrackUnsubscribed, (track) => { for (const el of track.detach()) el.remove(); });
  return {
    connect: async (url, token) => {
      await room.connect(url, token, { autoSubscribe: true });
      await room.startAudio().catch(() => {});
    },
    disconnect: async () => {
      await room.disconnect();
      sink.remove();
    },
    setMicEnabled: async (on) => { await room.localParticipant.setMicrophoneEnabled(on); },
    setOutputMuted: (m) => {
      outputMuted = m;
      sink.querySelectorAll('audio').forEach(apply);
    },
    on: (h) => {
      room.on(lk.RoomEvent.ActiveSpeakersChanged, (ps) => h.speaking(ps.map((p) => p.identity)));
      room.on(lk.RoomEvent.Reconnecting, () => h.reconnecting());
      room.on(lk.RoomEvent.Reconnected, () => h.reconnected());
      room.on(lk.RoomEvent.Disconnected, (reason) => h.disconnected(reason == null || reason === lk.DisconnectReason.CLIENT_INITIATED ? null : String(reason)));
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
    });
    window.addEventListener('beforeunload', () => { void shared?.leave(); });
  }
  return shared;
}

export function useVoice(v: VoiceClient): VoiceState {
  return useSyncExternalStore(v.subscribe, v.get, v.get);
}
