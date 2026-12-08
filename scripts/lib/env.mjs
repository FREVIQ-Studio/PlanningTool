// .env.local 읽기 (값은 절대 출력하지 않는다)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadEnv(root) {
  const out = { ...process.env };
  for (const name of ['.env', '.env.local']) {
    const p = join(root, name);
    if (!existsSync(p)) continue;
    for (const raw of readFileSync(p, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val !== '' && !(key in process.env)) out[key] = val;
    }
  }
  return out;
}
