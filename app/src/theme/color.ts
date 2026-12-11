// 테마 색 계산 도구: HEX 읽기·쓰기, 섞기, HSL 채도, WCAG 대비.
// 테마 엔진(engine.ts)과 설정 패널이 함께 쓴다. DOM에 의존하지 않는다.

export type Rgb = { r: number; g: number; b: number };

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** '#abc', 'abc', '#aabbcc'를 받는다. 아니면 null */
export function parseHex(value: string): Rgb | null {
  const m = HEX.exec(value.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function isHex(value: unknown): value is string {
  return typeof value === 'string' && parseHex(value) !== null;
}

const clamp = (v: number, lo = 0, hi = 255) => Math.min(hi, Math.max(lo, v));

export function toHex({ r, g, b }: Rgb): string {
  return '#' + [r, g, b].map((v) => Math.round(clamp(v)).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** 6자리 대문자 HEX로 맞춘다. 읽을 수 없으면 fallback */
export function normalizeHex(value: string, fallback = '#000000'): string {
  const rgb = parseHex(value);
  return rgb ? toHex(rgb) : fallback;
}

const rgbOf = (hex: string): Rgb => parseHex(hex) ?? { r: 0, g: 0, b: 0 };

/** a와 b를 섞는다. t=0이면 a, t=1이면 b */
export function mix(a: string, b: string, t: number): string {
  const x = rgbOf(a), y = rgbOf(b);
  const k = clamp(t, 0, 1);
  return toHex({ r: x.r + (y.r - x.r) * k, g: x.g + (y.g - x.g) * k, b: x.b + (y.b - x.b) * k });
}

/** CSS용 rgba() 문자열 */
export function alpha(hex: string, a: number): string {
  const { r, g, b } = rgbOf(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(clamp(a, 0, 1) * 1000) / 1000})`;
}

export type Hsl = { h: number; s: number; l: number };

export function toHsl(hex: string): Hsl {
  const { r, g, b } = rgbOf(hex);
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === R) h = (G - B) / d + (G < B ? 6 : 0);
  else if (max === G) h = (B - R) / d + 2;
  else h = (R - G) / d + 4;
  return { h: h * 60, s, l };
}

export function fromHsl({ h, s, l }: Hsl): string {
  const S = clamp(s, 0, 1), L = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * L - 1)) * S;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = L - c / 2;
  return toHex({ r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 });
}

/** 채도를 factor배로 바꾼다(1이면 그대로, 0이면 회색) */
export function saturate(hex: string, factor: number): string {
  if (factor === 1) return normalizeHex(hex);
  const hsl = toHsl(hex);
  return fromHsl({ ...hsl, s: clamp(hsl.s * factor, 0, 1) });
}

/** WCAG 상대 휘도 */
export function luminance(hex: string): number {
  const { r, g, b } = rgbOf(hex);
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 대비율(1~21) */
export function contrast(a: string, b: string): number {
  const la = luminance(a), lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * fg를 bg와 ratio 이상 대비가 나도록 밝히거나 어둡게 한다. 색조는 되도록 남긴다.
 * bg가 어두우면 흰색 쪽, 밝으면 검은색 쪽으로 먼저 옮기고, 그쪽으로 닿지 않으면 반대쪽을 본다.
 */
export function ensureContrast(fg: string, bg: string, ratio: number): string {
  const start = normalizeHex(fg);
  if (contrast(start, bg) >= ratio) return start;
  const darkBg = luminance(bg) < 0.18;
  const order = darkBg ? ['#FFFFFF', '#000000'] : ['#000000', '#FFFFFF'];
  let best = start;
  for (const target of order) {
    if (contrast(target, bg) < ratio) {
      if (contrast(target, bg) > contrast(best, bg)) best = target;
      continue;
    }
    // 이분 탐색으로 가장 덜 옮긴 색을 찾는다
    let lo = 0, hi = 1;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (contrast(mix(start, target, mid), bg) >= ratio) hi = mid;
      else lo = mid;
    }
    return mix(start, target, hi);
  }
  return best;
}

/** bg 위에서 더 잘 읽히는 글자색(흰색 또는 거의 검은색) */
export function readableOn(bg: string, dark = '#0B0D12', light = '#FFFFFF'): string {
  return contrast(light, bg) >= contrast(dark, bg) ? light : dark;
}
