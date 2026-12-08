import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 앱 소스는 app/, 환경 변수는 저장소 루트의 .env.local (VITE_ 접두사 허용 목록만 번들에 들어감)
export default defineConfig({
  root: 'app',
  envDir: '..',
  envPrefix: ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_APP_'],
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 2000 },
  test: {
    root: '.',
    include: ['app/src/**/*.test.ts', 'app/src/**/*.test.tsx', 'scripts/**/*.test.mjs', 'supabase/functions/**/*.test.ts', 'tools/**/*.test.mjs'],
    environment: 'jsdom',
  },
} as never);
