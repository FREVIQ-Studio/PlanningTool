// @vitest-environment node
// 테마(app/src/theme): CSS 파일에 하드코딩 색이 없는지, 엔진이 만드는 토큰이 tokens.css에 기본값으로 있는지 본다.
// (vitest의 jsdom 환경은 CSS ?raw를 빈 문자열로 주므로 여기서 파일을 직접 읽는다.)
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildTokens } from '../app/src/theme/engine.ts';
import { builtinTheme } from '../app/src/theme/presets.ts';

const SRC = fileURLToPath(new URL('../app/src', import.meta.url));
const TOKENS = join(SRC, 'styles', 'tokens.css');

function cssFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...cssFiles(p));
    else if (p.endsWith('.css')) out.push(p);
  }
  return out;
}

describe('테마 CSS', () => {
  const files = cssFiles(SRC).filter((f) => f !== TOKENS);
  it('CSS 파일을 찾았다', () => { expect(files.length).toBeGreaterThan(10); });
  it.each(files.map((f) => [relative(SRC, f)]))('%s: 색은 토큰으로 쓴다(#hex, rgb() 없음)', (rel) => {
    const css = readFileSync(join(SRC, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) ?? []).toEqual([]);
  });
  it('엔진이 만드는 토큰은 tokens.css 밝음·어두움 기본값에도 있다', () => {
    const css = readFileSync(TOKENS, 'utf8');
    const cut = css.indexOf('[data-theme="dark"]');
    const light = css.slice(0, cut), dark = css.slice(cut);
    for (const id of ['folio-light', 'folio-dark']) {
      const tokens = buildTokens(builtinTheme(id));
      const part = id === 'folio-light' ? light : dark;
      for (const [name, value] of Object.entries(tokens)) expect(part, name).toContain(`${name}: ${value};`);
    }
  });
});
