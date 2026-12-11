import { createClient } from '@supabase/supabase-js';
import { secureStorage } from './native';
import { projectUrl as url } from './project';
import { backend, ensureRelay, makeRelayFetch, makeRelayWebSocket, relayNow } from './backend';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const configMissing = !url || !key;
// 서버 모드(Folio 서버 설계 4.6)는 세션 저장 키를 따로 둔다: 클라우드 세션을 들고 가지 않고 모두 다시 로그인한다
export const sessionStorageKey = backend === 'server' ? 'folio-server-session' : 'planningtool-session';

// 서버 모드: 요청과 실시간 WebSocket을 Rust 로컬 중계로 보낸다(lib/backend.ts). cloud는 그대로
const viaRelay = backend === 'server' && url
  ? { global: { fetch: makeRelayFetch(url, ensureRelay) }, realtime: { transport: makeRelayWebSocket(url, relayNow) } }
  : {};

export const supabase = createClient(url ?? 'http://invalid.local', key ?? 'missing', {
  ...viaRelay,
  auth: {
    storage: secureStorage,
    storageKey: sessionStorageKey,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});
