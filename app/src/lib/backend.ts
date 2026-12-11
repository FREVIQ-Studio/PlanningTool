// 백엔드 고르기 (Folio 서버 설계 4.6)
// - 빌드 스위치 VITE_APP_BACKEND=server|cloud. 기본은 cloud(지금 팀이 쓰는 Supabase 그대로)다.
// - server: Supabase 호출을 서버 PC의 Folio 서버로 보낸다. WebView는 서버의 사설 CA를 믿지 않으므로
//   주소를 Rust 로컬 중계(src-tauri/src/chat/relay.rs, 127.0.0.1)로 바꿔 보낸다. 중계가 고정 CA로 서버에 잇는다.
// - 서버 연결 정보(주소·같은 망 주소·루트 인증서)는 빌드에 넣는다(VITE_APP_SERVER_ENDPOINT, endpoint.json 내용).
//   모두 공개 값이다. 로그인 전에 필요하므로 Supabase app_meta에서 받을 수 없다.
//   이 PC에 기억한 연결 정보(설정에서 endpoint.json 가져오기)가 있으면 그것을 쓴다.
import { invoke } from '@tauri-apps/api/core';
import { MessengerEndpoint } from '../chat/protocol';

export type Backend = 'cloud' | 'server';

export function backendOf(value: unknown): Backend {
  return value === 'server' ? 'server' : 'cloud';
}

export function parseServerEndpoint(raw: unknown): MessengerEndpoint | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const r = MessengerEndpoint.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export const backend: Backend = backendOf(import.meta.env.VITE_APP_BACKEND);
export const serverEndpoint = backend === 'server' ? parseServerEndpoint(import.meta.env.VITE_APP_SERVER_ENDPOINT) : null;
/** 서버 모드에서 supabase-js가 쓰는 주소(공인 주소의 origin). 실제 요청은 중계로 간다 */
export const serverOrigin = serverEndpoint ? new URL(serverEndpoint.urls[0]).origin : undefined;

/** 중계로 보낼 수 있는 경로(relay.rs FOLIO_PREFIXES와 같다) */
export const RELAY_PREFIXES = ['/rest/v1', '/auth/v1', '/storage/v1', '/realtime/v1', '/functions/v1'] as const;

/** origin으로 시작하는 Folio 경로면 중계 주소로 바꾼다. 아니면 null(다른 곳으로는 보내지 않는다) */
export function toRelay(url: string, origin: string, base: string): string | null {
  if (!url.startsWith(`${origin}/`)) return null;
  const rest = url.slice(origin.length);
  const ok = RELAY_PREFIXES.some((p) => rest === p || rest.startsWith(`${p}/`) || rest.startsWith(`${p}?`));
  return ok ? `${base}${rest}` : null;
}

export interface RelayInfo { port: number; http_base: string; ws_base: string }
export interface RelayDeps {
  getEndpoint(): Promise<MessengerEndpoint | null>;
  setEndpoint(endpoint: MessengerEndpoint): Promise<unknown>;
  relay(): Promise<RelayInfo>;
}

const tauriDeps: RelayDeps = {
  getEndpoint: () => invoke<MessengerEndpoint | null>('chat_get_endpoint'),
  setEndpoint: (endpoint) => invoke('chat_set_endpoint', { endpoint }),
  relay: () => invoke<RelayInfo>('chat_relay'),
};

/** 중계를 한 번 띄운다. 연결 정보가 이 PC에 없으면 빌드에 넣은 것을 등록한다. 실패하면 다음 호출이 다시 시도한다 */
export function relayStarter(endpoint: MessengerEndpoint | null, deps: RelayDeps = tauriDeps) {
  let info: RelayInfo | null = null;
  let pending: Promise<RelayInfo> | null = null;
  const ensure = (): Promise<RelayInfo> => {
    if (info) return Promise.resolve(info);
    pending ??= (async () => {
      if (!(await deps.getEndpoint())) {
        if (!endpoint) throw new Error('서버 연결 정보가 빌드에 없습니다.');
        await deps.setEndpoint(endpoint);
      }
      info = await deps.relay();
      return info;
    })().catch((e: unknown) => {
      pending = null;
      throw e;
    });
    return pending;
  };
  return { ensure, now: () => info };
}

const starter = relayStarter(serverEndpoint);
/** 서버 모드: 첫 화면 전에 한 번 부른다(main.tsx). 실시간 WebSocket은 동기로 주소를 정해야 하기 때문이다 */
export const ensureRelay = starter.ensure;

/** supabase-js global.fetch: 가상 주소(serverOrigin)를 중계 주소로 바꿔 보낸다 */
export function makeRelayFetch(origin: string, ensure: () => Promise<RelayInfo>): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const { http_base } = await ensure();
    const target = toRelay(url, origin, http_base);
    if (!target) throw new TypeError('서버 모드에서 보낼 수 없는 주소입니다.');
    return input instanceof Request ? globalThis.fetch(new Request(target, input), init) : globalThis.fetch(target, init);
  };
}

/** supabase-js realtime.transport: wss://<서버>/realtime/v1/... 를 중계 ws 주소로 바꾼다 */
export function makeRelayWebSocket(origin: string, now: () => RelayInfo | null): typeof WebSocket {
  const wsOrigin = origin.replace(/^https:/, 'wss:');
  return class RelayWebSocket extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      const info = now();
      const target = info ? toRelay(String(address), wsOrigin, info.ws_base) : null;
      if (!target) throw new Error('로컬 중계가 준비되지 않았습니다.');
      super(target, protocols);
    }
  };
}

export const relayNow = starter.now;
