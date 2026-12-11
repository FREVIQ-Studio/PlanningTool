import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// messenger/ 아래 모든 패키지(protocol, server, …)의 시험. 루트 vite.config.ts와 따로 돈다.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@folio\/messenger-protocol\/node$/, replacement: here('./protocol/src/node.ts') },
      { find: /^@folio\/messenger-protocol$/, replacement: here('./protocol/src/index.ts') },
    ],
  },
  test: {
    root: here('.'),
    include: ['**/test/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
    environment: 'node',
  },
});
