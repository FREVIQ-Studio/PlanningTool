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

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { loadEnv } = await import('./lib/env.mjs');
  const env = loadEnv(fileURLToPath(new URL('..', import.meta.url)));
  cspFor(env.VITE_SUPABASE_URL);
  if (process.argv.includes('--verify') && process.env.PLANNINGTOOL_CSP_URL !== env.VITE_SUPABASE_URL) {
    throw new Error('설치 파일은 npm run build로 빌드하세요. 이 명령이 Tauri의 프로젝트별 CSP를 적용합니다.');
  }
}
