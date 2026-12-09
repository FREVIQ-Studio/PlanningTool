// 로컬 부속: 쓰기 속도 제한, 감사 기록, 리비전 본문 캐시 (docs/DESIGN-ai-cli.md 6.3·6.4·6.7)
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './config';
import { PtError } from './errors';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 토큰 버킷 초당 2회·순간 10회, 명령당 쓰기 상한
export class WriteLimiter {
  private tokens = 10;
  private last = Date.now();
  private count = 0;
  constructor(private readonly maxWrites = 100, private readonly rate = 2, private readonly burst = 10) {}
  async take(): Promise<void> {
    if (++this.count > this.maxWrites) {
      throw new PtError('LIMIT', `한 명령의 쓰기 상한(${this.maxWrites}회)을 넘었습니다. --max-writes로 올리거나 나눠서 실행하세요.`, { reason: 'rate' });
    }
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
      this.last = now;
      if (this.tokens >= 1) { this.tokens -= 1; return; }
      await sleep(Math.ceil(((1 - this.tokens) / this.rate) * 1000));
    }
  }
}

// 감사: 쓰기마다 한 줄. 본문·비밀 없음. 30일 보관.
export function audit(entry: { profile: string; command: string; rpc: string; target?: unknown; request_id: string; result: string }): void {
  try {
    const dir = join(dataDir(), 'audit');
    mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    appendFileSync(join(dir, `${day}-${process.pid}.jsonl`), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
    if (Math.random() < 0.05) {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (Date.now() - statSync(p).mtimeMs > 30 * 86400_000) rmSync(p, { force: true });
      }
    }
  } catch { /* 감사 기록 실패는 명령 결과를 바꾸지 않는다 */ }
}

// 리비전 본문 캐시: 반환 전에 현재 세션으로 열람 권한을 확인한다(호출 측). LRU 200MB.
const CACHE_LIMIT = 200 * 1024 * 1024;
function cacheDir(host: string, userId: string) { return join(dataDir(), 'cache', host, userId); }

export const revCache = {
  get(host: string, userId: string, revId: number): { title: string; content: string } | null {
    try {
      const p = join(cacheDir(host, userId), String(revId));
      const v = JSON.parse(readFileSync(p, 'utf8'));
      writeFileSync(p + '.t', '');  // 최근 사용 표시
      return typeof v?.content === 'string' ? v : null;
    } catch { return null; }
  },
  put(host: string, userId: string, revId: number, v: { title: string; content: string }) {
    try {
      const dir = cacheDir(host, userId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, String(revId)), JSON.stringify(v));
      if (Math.random() < 0.1) this.prune(dir);
    } catch { /* 캐시 실패는 무시 */ }
  },
  drop(host: string, userId: string, revId: number) {
    rmSync(join(cacheDir(host, userId), String(revId)), { force: true });
  },
  clearUser(host: string, userId: string) {
    rmSync(cacheDir(host, userId), { recursive: true, force: true });
  },
  prune(dir: string) {
    const files = readdirSync(dir).filter((f) => /^\d+$/.test(f)).map((f) => {
      const p = join(dir, f);
      let t = statSync(p).mtimeMs;
      try { t = Math.max(t, statSync(p + '.t').mtimeMs); } catch { /* 표시 없음 */ }
      return { p, size: statSync(p).size, t };
    }).sort((a, b) => b.t - a.t);
    let total = 0;
    for (const f of files) {
      total += f.size;
      if (total > CACHE_LIMIT) { rmSync(f.p, { force: true }); rmSync(f.p + '.t', { force: true }); }
    }
  },
};
