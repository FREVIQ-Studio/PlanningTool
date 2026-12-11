// 메신저 전송 계층(src-tauri/src/chat)을 부르는 얇은 층 (설계 4.6).
// 화면은 경로 이름과 인자만 넘긴다. 호스트·토큰·TLS·멱등 해시는 Rust가 정한다.
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { MessengerEndpoint, RouteBody, RouteName, RouteParams, RouteQuery, RouteResponse } from './protocol';

/** Rust ChatError. kind: config · auth · invalid · network · tls · timeout · http */
export interface ChatError {
  kind: 'config' | 'auth' | 'invalid' | 'network' | 'tls' | 'timeout' | 'http';
  status?: number;
  code?: string;
  message: string;
  details?: { reason?: string; retry_at?: string; issues?: { path: string; message: string }[]; [k: string]: unknown };
}

export function isChatError(e: unknown): e is ChatError {
  return !!e && typeof e === 'object' && 'kind' in e && 'message' in e;
}
export const errorReason = (e: unknown) => (isChatError(e) ? e.details?.reason : undefined);
export function errorText(e: unknown): string {
  if (isChatError(e)) {
    const issues = e.details?.issues?.map((i) => `${i.path}: ${i.message}`).join(', ');
    return issues ? `${e.message} (${issues})` : e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export type ConnState = 'idle' | 'connecting' | 'syncing' | 'live' | 'reconnecting' | 'auth_required' | 'forbidden' | 'too_old' | 'stopped';
export interface ConnStatus { state: ConnState; retry_in_ms?: number; close_code?: number; detail?: string }
export type FrameKind = 'sync' | 'event' | 'ephemeral';
export interface Frame { kind: FrameKind; data: unknown }

export interface RequestOptions<K extends RouteName> {
  params?: RouteParams<K>;
  query?: RouteQuery<K>;
  body?: RouteBody<K>;
  /** 쓰기 재시도는 같은 요청 ID로(설계 7.6). 메시지 보내기는 이 값이 client_msg_id가 된다 */
  requestId?: string;
}

export const chat = {
  setEndpoint: (endpoint: MessengerEndpoint) => invoke<{ changed: boolean; first: boolean }>('chat_set_endpoint', { endpoint }),
  getEndpoint: () => invoke<MessengerEndpoint | null>('chat_get_endpoint'),
  /** 이 PC의 같은 망 주소(예: 172.30.1.58). 연결만 이 주소로, 인증서 이름·Host는 공인 주소. null이면 지운다 */
  setLan: (lan: string | null) => invoke<string | null>('chat_set_lan', { lan }),
  getLan: () => invoke<string | null>('chat_get_lan'),
  testEndpoint: (endpoint: MessengerEndpoint) => invoke<RouteResponse<'meta'>>('chat_test_endpoint', { endpoint }),
  session: (userId: string) => invoke<{ has_session: boolean; endpoint: boolean; status: ConnStatus | null }>('chat_session', { userId }),
  login: (userId: string, ticket: unknown, directory: unknown) =>
    invoke<Omit<RouteResponse<'authTicket'>, 'session_token'>>('chat_login', { userId, ticket, directory }),
  request: <K extends RouteName>(route: K, o: RequestOptions<K> = {}) =>
    invoke<RouteResponse<K>>('chat_request', { route, params: o.params ?? null, query: o.query ?? null, body: o.body ?? null, requestId: o.requestId ?? null }),
  logout: () => invoke<void>('chat_logout'),
  connect: () => invoke<void>('chat_connect'),
  disconnect: () => invoke<void>('chat_disconnect'),
  poke: () => invoke<void>('chat_poke'),
  typing: (channelId: number, threadRootId: number | null) => invoke<void>('chat_typing', { channelId, threadRootId }),
  activity: () => invoke<void>('chat_activity'),
  focus: (channelId: number | null) => invoke<void>('chat_focus', { channelId }),
  setToasts: (enabled: boolean) => invoke<void>('chat_set_toasts', { enabled }),
  pickFiles: () => invoke<{ token: string; name: string; size: number; content_type: string }[]>('chat_pick_files'),
  uploadPicked: (token: string, requestId: string) => invoke<RouteResponse<'fileUpload'>>('chat_upload_picked', { token, requestId }),
  uploadBytes: async (name: string, type: string, bytes: Uint8Array, requestId: string) =>
    invoke<RouteResponse<'fileUpload'>>('chat_upload_bytes', bytes, {
      headers: { 'x-chat-name': encodeURIComponent(name), 'x-chat-type': type, 'x-chat-request-id': requestId },
    }),
  download: (fileId: string, name: string) => invoke<string>('chat_download', { fileId, name }),
  image: async (fileId: string, sha256: string) => new Uint8Array(await invoke<ArrayBuffer>('chat_image', { fileId, sha256 })),
  /** 로컬 중계 주소(음성 신호, selfhost-voice-design 3장) */
  relay: () => invoke<{ port: number; http_base: string; ws_base: string }>('chat_relay'),
};

export const onFrame = (fn: (f: Frame) => void): Promise<UnlistenFn> => listen<Frame>('chat://frame', (e) => fn(e.payload));
export const onStatus = (fn: (s: ConnStatus) => void): Promise<UnlistenFn> => listen<ConnStatus>('chat://status', (e) => fn(e.payload));

export const newRequestId = (): string => crypto.randomUUID();
