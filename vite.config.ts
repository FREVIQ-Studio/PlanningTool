import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const page = (name: string) => fileURLToPath(new URL(`./app/${name}`, import.meta.url));

/**
 * Excalidraw 0.18.1은 window.EXCALIDRAW_ASSET_PATH가 설정돼 있어도
 * new FontFace()의 src 목록에 항상 https://esm.sh/... 폴백 URL을 함께 넣는다.
 * Chromium/WebView2는 new FontFace() 시점에 src 목록의 모든 URL에 대해 CSP font-src를 검사하므로
 * 오프라인·엄격한 CSP(font-src 'self') 환경에서 230건의 CSP 위반을 유발한다.
 * EXCALIDRAW_ASSET_PATH가 설정된 경우 CDN 폴백을 생략하도록 빌드 시 치환한다.
 */
function excalidrawNoCdnFallback(): Plugin {
  return {
    name: 'excalidraw-no-cdn-fallback',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@excalidraw/excalidraw')) return null;
      if (!code.includes('ASSETS_FALLBACK_URL')) return null;
      const replaced = code.replace(
        /return (\w+)\.push\(new URL\((\w+),(\w+)\.ASSETS_FALLBACK_URL\)\),\1/g,
        'return $1.length?$1:($1.push(new URL($2,$3.ASSETS_FALLBACK_URL)),$1)',
      );
      return replaced === code ? null : { code: replaced, map: null };
    },
  };
}

// 앱 소스는 app/, 환경 변수는 저장소 루트의 .env.local (VITE_ 접두사 허용 목록만 번들에 들어감)
export default defineConfig({
  root: 'app',
  envDir: '..',
  envPrefix: ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_APP_'],
  plugins: [excalidrawNoCdnFallback(), react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  // notify.html: Folio 알림 창(0.6.3, src-tauri/src/popup.rs), call.html: 통화 창(0.7.1, src-tauri/src/callwin.rs)
  build: {
    outDir: '../dist', emptyOutDir: true, target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 2000,
    rollupOptions: { input: { main: page('index.html'), notify: page('notify.html'), call: page('call.html') } },
  },
  test: {
    root: '.',
    include: ['app/src/**/*.test.ts', 'app/src/**/*.test.tsx', 'scripts/**/*.test.mjs', 'supabase/functions/**/*.test.ts', 'cli/test/**/*.test.ts'],
    environment: 'jsdom',
  },
} as never);
