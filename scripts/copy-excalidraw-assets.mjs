// Copies Excalidraw local font assets (excluding 12.4MB Chinese Xiaolai font)
// into app/public/excalidraw-assets/fonts so EXCALIDRAW_ASSET_PATH works 100% offline with zero CDN requests.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcFonts = join(root, 'node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod', 'fonts');
const dstFonts = join(root, 'app', 'public', 'excalidraw-assets', 'fonts');

const EXCLUDED_FAMILIES = new Set(['Xiaolai']);

if (!existsSync(srcFonts)) {
  console.error('Excalidraw fonts not found at:', srcFonts);
  process.exit(1);
}

rmSync(dstFonts, { recursive: true, force: true });
mkdirSync(dstFonts, { recursive: true });

let totalBytes = 0;
let fileCount = 0;

for (const entry of readdirSync(srcFonts)) {
  if (EXCLUDED_FAMILIES.has(entry)) continue;
  const from = join(srcFonts, entry);
  const to = join(dstFonts, entry);
  cpSync(from, to, { recursive: true });
  for (const f of readdirSync(to)) {
    const st = statSync(join(to, f));
    if (st.isFile()) {
      totalBytes += st.size;
      fileCount += 1;
    }
  }
}

console.log(`Copied ${fileCount} Excalidraw font files (${(totalBytes / 1024).toFixed(1)} KiB) to app/public/excalidraw-assets/fonts (excluded: ${[...EXCLUDED_FAMILIES].join(', ')})`);
