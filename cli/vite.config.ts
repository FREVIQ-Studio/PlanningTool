// CLI 번들: cli/dist/pt.mjs 한 파일. 네이티브 모듈(@napi-rs/keyring)만 외부.
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  root,
  logLevel: 'warn',
  publicDir: false,
  ssr: { noExternal: true, external: ['@napi-rs/keyring'], target: 'node' },
  build: {
    ssr: 'cli/src/main.ts',
    outDir: 'cli/dist',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: false,
    rollupOptions: { output: { entryFileNames: 'pt.mjs', codeSplitting: false, format: 'es' } } as never,
  },
});
