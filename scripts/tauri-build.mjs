import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib/env.mjs';
import { cspFor } from './gen-csp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { VITE_SUPABASE_URL } = loadEnv(root);
const csp = cspFor(VITE_SUPABASE_URL);
const work = mkdtempSync(join(tmpdir(), 'planningtool-csp-'));
try {
  const config = join(work, 'tauri.conf.json');
  writeFileSync(config, JSON.stringify({ app: { security: { csp } } }));
  const tauri = join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  const result = spawnSync(process.execPath, [tauri, 'build', '--config', config, ...process.argv.slice(2)], {
    cwd: root, env: { ...process.env, PLANNINGTOOL_CSP_URL: VITE_SUPABASE_URL }, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally { rmSync(work, { recursive: true }); }
