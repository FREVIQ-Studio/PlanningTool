// Bundle the probe with esbuild and build a Node SEA exe with `node --build-sea`.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

fs.mkdirSync('dist', { recursive: true });
await build({
  entryPoints: ['src/probe.mjs'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  outfile: 'dist/probe.bundle.mjs',
  logLevel: 'warning',
});
const config = {
  main: 'dist/probe.bundle.mjs',
  mainFormat: 'module',
  output: 'dist/folio-p0-probe.exe',
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  useSnapshot: false,
};
fs.writeFileSync('dist/sea-config.json', JSON.stringify(config, null, 2));
execFileSync(process.execPath, ['--build-sea', 'dist/sea-config.json'], { stdio: 'inherit' });
console.log('built', config.output, fs.statSync(config.output).size, 'bytes');
