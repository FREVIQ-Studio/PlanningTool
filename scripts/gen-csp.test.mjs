// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { backendOf, baseConfig, cspFor, cspForEnv, cspTarget } from './gen-csp.mjs';
describe('Tauri CSP', () => {
  it('기본 정책은 IPC와 앱 자체만 연결한다', () => {
    expect(baseConfig.app.security.csp).toContain("connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*;");
    expect(baseConfig.app.security.csp).toContain("font-src 'self';");
    // 메신저 영상·소리는 받은 파일의 Blob으로만 튼다. 원격 주소는 열지 않는다
    expect(baseConfig.app.security.csp).toContain("media-src 'self' blob:;");
    expect(baseConfig.app.security.csp).not.toMatch(/\*\.supabase|wss:/);
    // v0.5.0 HTML 미리보기: 별도 출처 하나만 iframe으로 허용한다
    expect(baseConfig.app.security.csp).toContain('frame-src http://ptpreview.localhost ptpreview:;');
  });
  it('정확한 프로젝트 한 곳만 추가한다', () => {
    expect(cspFor('https://example.supabase.co/')).toContain("connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:* https://example.supabase.co wss://example.supabase.co;");
  });
  it.each([undefined, 'http://example.supabase.co', 'https://example.supabase.co.evil.test', 'https://example.supabase.co/other'])(
    '설치판 연결에 잘못된 URL을 거부한다 (%s)', (url) => expect(() => cspFor(url)).toThrow());
});

describe('빌드 스위치 (Folio 서버 설계 4.6)', () => {
  const ca = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----';
  const endpoint = JSON.stringify({ urls: ['https://203.0.113.5:8443', 'https://192.168.0.10:8443'], tls: { mode: 'pinned', ca_pem: [ca] }, updated_at: '2026-12-12T00:00:00Z' });
  const server = { VITE_APP_BACKEND: 'server', VITE_APP_SERVER_ENDPOINT: endpoint, VITE_SUPABASE_PUBLISHABLE_KEY: 'eyJ.x.y' };
  it('기본은 cloud이고 cloud CSP는 그대로다', () => {
    expect(backendOf({})).toBe('cloud');
    expect(backendOf({ VITE_APP_BACKEND: 'other' })).toBe('cloud');
    const env = { VITE_SUPABASE_URL: 'https://example.supabase.co' };
    expect(cspForEnv(env)).toBe(cspFor(env.VITE_SUPABASE_URL));
    expect(cspTarget(env)).toBe('https://example.supabase.co');
  });
  it('server는 원격 출처를 넣지 않는다(127.0.0.1 중계만)', () => {
    const csp = cspForEnv({ ...server, VITE_SUPABASE_URL: 'https://example.supabase.co' });
    expect(csp).toBe(baseConfig.app.security.csp);
    expect(csp).not.toMatch(/supabase|203\.0\.113|wss:/);
    expect(cspTarget(server)).toBe('server:https://203.0.113.5:8443');
  });
  it.each([
    ['연결 정보 없음', { ...server, VITE_APP_SERVER_ENDPOINT: undefined }],
    ['JSON 아님', { ...server, VITE_APP_SERVER_ENDPOINT: 'nope' }],
    ['http 주소', { ...server, VITE_APP_SERVER_ENDPOINT: endpoint.replace('https://203', 'http://203') }],
    ['경로 붙은 주소', { ...server, VITE_APP_SERVER_ENDPOINT: endpoint.replace(':8443"', ':8443/x"') }],
    ['CA 없음', { ...server, VITE_APP_SERVER_ENDPOINT: endpoint.replace(/"ca_pem":\[[^\]]*\]/, '"ca_pem":[]') }],
    ['공개 키 없음', { ...server, VITE_SUPABASE_PUBLISHABLE_KEY: '' }],
  ])('server 빌드 설정이 틀리면 멈춘다: %s', (_name, env) => expect(() => cspForEnv(env)).toThrow());
});
