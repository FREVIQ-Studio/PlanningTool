import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const iso = (ms: number): string => new Date(ms).toISOString();
export const isoOrNull = (ms: number | null | undefined): string | null => (ms == null ? null : iso(ms));

export function sha256hex(s: string | Uint8Array): string {
  return createHash('sha256').update(s).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

/** "0.6.0" < "0.6.1". 숫자가 아닌 꼬리(-beta)는 무시한다. 읽을 수 없으면 0.0.0 */
export function compareVersion(a: string, b: string): number {
  const p = (v: string) => (/^(\d+)\.(\d+)\.(\d+)/.exec(v) ?? [0, 0, 0, 0]).slice(1).map(Number);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if (x[i]! !== y[i]!) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

/** SQL IN (?, ?, …) 자리 */
export const qs = (n: number): string => Array.from({ length: n }, () => '?').join(',');

export const bool = (v: unknown): boolean => v === 1 || v === true || v === 1n;
