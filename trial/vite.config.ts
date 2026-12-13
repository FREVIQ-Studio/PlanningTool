import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
export default defineConfig({
  root: import.meta.dirname,
  envDir: false,
  plugins: [
    react(),
    {
      name: 'sample-only',
      enforce: 'pre',
      resolveId(id, from) {
        if (!from) return;
        if (
          /^\.\.\/\.\.\/(auth\/AuthProvider|components\/ui|lib\/(queries|api|supabase|events))$/.test(id) ||
          (from.endsWith('/lib/editLease.ts') && id === './api')
        )
          return resolve(import.meta.dirname, 'data.ts');
      },
    },
  ],
  build: { target: 'es2022' },
});
