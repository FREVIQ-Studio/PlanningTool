import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const baseConfig = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));

/** 로컬 중계(src-tauri/src/chat/relay.rs, selfhost-voice-design 3장): 127.0.0.1의 임의 포트 */
export const LOCAL_RELAY = 'http://127.0.0.1:* ws://127.0.0.1:*';

export function cspFor(url, base = baseConfig.app.security.csp) {
  let project;
  try { project = new URL(url); } catch { throw new Error('빌드에 VITE_SUPABASE_URL이 필요합니다.'); }
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url) || project.origin !== url.replace(/\/$/, '')) {
    throw new Error('VITE_SUPABASE_URL은 https://<ref>.supabase.co 형식이어야 합니다.');
  }
  return base.replace(/(?:^|;\s*)connect-src[^;]*/, `; connect-src 'self' ipc: http://ipc.localhost ${LOCAL_RELAY} ${project.origin} wss://${project.host}`);
}

/** 빌드 스위치(Folio 서버 설계 4.6): VITE_APP_BACKEND=server|cloud, 기본 cloud */
export function backendOf(env) {
  return env.VITE_APP_BACKEND === 'server' ? 'server' : 'cloud';
}

const ENDPOINT_URL = /^https:\/\/(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?\/?$/;
const PEM = /^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/;

/** 서버 모드 빌드에 넣을 연결 정보(endpoint.json 내용, 공개 값)를 검사한다. 앱의 MessengerEndpoint와 같은 규칙 */
export function serverEndpointOf(raw) {
  let ep;
  try { ep = JSON.parse(raw ?? ''); } catch { throw new Error('서버 모드 빌드에는 VITE_APP_SERVER_ENDPOINT(endpoint.json 내용)가 필요합니다.'); }
  const urls = ep?.urls;
  if (!Array.isArray(urls) || urls.length < 1 || urls.length > 2 || !urls.every((u) => typeof u === 'string' && u.length <= 200 && ENDPOINT_URL.test(u))) {
    throw new Error('VITE_APP_SERVER_ENDPOINT의 urls는 https://<주소>:<포트> 1~2개여야 합니다.');
  }
  const tls = ep.tls;
  const pinned = tls?.mode === 'pinned' && Array.isArray(tls.ca_pem) && tls.ca_pem.length >= 1 && tls.ca_pem.length <= 2
    && tls.ca_pem.every((p) => typeof p === 'string' && p.length <= 16 * 1024 && PEM.test(p));
  if (!pinned && tls?.mode !== 'public') throw new Error('VITE_APP_SERVER_ENDPOINT의 tls는 pinned(ca_pem) 또는 public이어야 합니다.');
  if (typeof ep.updated_at !== 'string' || !ep.updated_at) throw new Error('VITE_APP_SERVER_ENDPOINT에 updated_at이 없습니다.');
  return ep;
}

/**
 * 빌드 환경으로 CSP를 정한다. cloud: Supabase 프로젝트 한 곳을 더한다.
 * server: 원격 출처를 더하지 않는다. 모든 요청이 이미 허용된 127.0.0.1 중계로 간다
 */
export function cspForEnv(env, base = baseConfig.app.security.csp) {
  if (backendOf(env) === 'server') {
    serverEndpointOf(env.VITE_APP_SERVER_ENDPOINT);
    if (!env.VITE_SUPABASE_PUBLISHABLE_KEY) throw new Error('서버 모드 빌드에는 VITE_SUPABASE_PUBLISHABLE_KEY(Folio 서버 공개 키)가 필요합니다.');
    return base;
  }
  return cspFor(env.VITE_SUPABASE_URL, base);
}

/** npm run build가 CSP를 정한 대상(--verify가 같은 값인지 본다) */
export function cspTarget(env) {
  return backendOf(env) === 'server' ? `server:${serverEndpointOf(env.VITE_APP_SERVER_ENDPOINT).urls[0]}` : env.VITE_SUPABASE_URL;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { loadEnv } = await import('./lib/env.mjs');
  const env = loadEnv(fileURLToPath(new URL('..', import.meta.url)));
  cspForEnv(env);
  if (process.argv.includes('--verify') && process.env.PLANNINGTOOL_CSP_URL !== cspTarget(env)) {
    throw new Error('설치 파일은 npm run build로 빌드하세요. 이 명령이 Tauri의 프로젝트별 CSP를 적용합니다.');
  }
}
