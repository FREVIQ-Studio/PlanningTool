import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stylesheet = readFileSync(new URL('../app/src/styles/tokens.css', import.meta.url), 'utf8');
function tokens(selector) {
  const start = stylesheet.indexOf(selector);
  const body = stylesheet.slice(stylesheet.indexOf('{', start) + 1, stylesheet.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*(#[\da-f]{6})(?=[;,\s])/gi)].map((match) => [match[1], match[2]]));
}
function luminance(color) {
  const channels = color.slice(1).match(/../g).map((pair) => parseInt(pair, 16) / 255)
    .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
}
export function contrast(foreground, background) {
  const levels = [luminance(foreground), luminance(background)].sort((a,b) => b - a);
  return (levels[0] + .05) / (levels[1] + .05);
}
export function contrastResults() {
  const light = tokens(':root {');
  const palettes = { light, dark: { ...light, ...tokens(':root[data-theme="dark"] {') } };
  const pairs = [
    ['--text','--surface'], ['--text','--bg'], ['--muted','--surface'], ['--muted','--bg'], ['--muted','--surface-2'],
    ['--link','--surface'], ['--link','--accent-weak'], ['--on-primary','--primary-bg'], ['--on-navy','--navy'],
    ['--danger','--danger-bg'], ['--warn','--warn-bg'], ['--ok','--ok-bg'], ['--info','--info-bg'],
  ];
  return Object.entries(palettes).flatMap(([theme, palette]) => {
    const start = theme === 'light' ? 0 : stylesheet.indexOf(':root[data-theme');
    const gradient = stylesheet.slice(start).match(/--accent-grad:[^;]+/)?.[0].match(/#[\da-f]{6}/gi) ?? [];
    return [
      ...pairs.map(([fg,bg]) => ({ theme, fg, bg, ratio: contrast(palette[fg], palette[bg]) })),
      ...gradient.map((bg) => ({ theme, fg: '--hero-text', bg, ratio: contrast(palette['--hero-text'], bg) })),
    ];
  });
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const results = contrastResults();
  for (const result of results) console.log(result.theme, result.fg, result.bg, result.ratio.toFixed(2));
  process.exitCode = Number(results.some(({ratio}) => ratio < 4.5));
}
