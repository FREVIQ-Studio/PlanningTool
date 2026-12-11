// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { baseConfig, cspFor } from './gen-csp.mjs';
describe('Tauri CSP', () => {
  it('기본 정책은 IPC와 앱 자체만 연결한다', () => {
    expect(baseConfig.app.security.csp).toContain("connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*;");
    expect(baseConfig.app.security.csp).toContain("font-src 'self';");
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
