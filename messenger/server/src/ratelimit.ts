// 한도 (설계 11.3). 같은 공유기 아래 팀원은 같은 IP로 보이므로 엄격한 한도는 사용자 기준이고,
// IP 차단은 인증 실패 반복에만 건다. 메모리에 두며 재시작하면 비워진다(AI 메시지 한도는 DB로 센다).
import type { Clock } from './context';

interface Window {
  start: number;
  count: number;
}

export class FixedWindow {
  private readonly m = new Map<string, Window>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly clock: Clock,
  ) {}
  /** 넘으면 다시 시도할 시각(ms), 아니면 null. 센다 */
  hit(key: string, n = 1): number | null {
    const now = this.clock.now();
    let w = this.m.get(key);
    if (!w || now - w.start >= this.windowMs) {
      w = { start: now, count: 0 };
      this.m.set(key, w);
    }
    if (w.count + n > this.limit) return w.start + this.windowMs;
    w.count += n;
    return null;
  }
  count(key: string): number {
    const w = this.m.get(key);
    if (!w || this.clock.now() - w.start >= this.windowMs) return 0;
    return w.count;
  }
  sweep(): void {
    const now = this.clock.now();
    for (const [k, w] of this.m) if (now - w.start >= this.windowMs) this.m.delete(k);
  }
}

/** 초당 rate, 순간 burst (메시지: 사람 초당 5건, 순간 20건) */
export class TokenBucket {
  private readonly m = new Map<string, { tokens: number; at: number }>();
  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
    private readonly clock: Clock,
  ) {}
  take(key: string): number | null {
    const now = this.clock.now();
    const b = this.m.get(key) ?? { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.ratePerSec);
    b.at = now;
    this.m.set(key, b);
    if (b.tokens < 1) return now + Math.ceil(((1 - b.tokens) / this.ratePerSec) * 1000);
    b.tokens -= 1;
    return null;
  }
  sweep(): void {
    const now = this.clock.now();
    for (const [k, b] of this.m) if (now - b.at > 60_000) this.m.delete(k);
  }
}

/** 10분에 20건 넘는 인증 실패 → 15분 차단 */
export class AuthFailureGuard {
  private readonly fails: FixedWindow;
  private readonly blocked = new Map<string, number>();
  constructor(private readonly clock: Clock, limit = 20, windowMs = 10 * 60_000, private readonly blockMs = 15 * 60_000) {
    this.fails = new FixedWindow(limit, windowMs, clock);
  }
  blockedUntil(ip: string): number | null {
    const until = this.blocked.get(ip);
    if (until === undefined) return null;
    if (this.clock.now() >= until) {
      this.blocked.delete(ip);
      return null;
    }
    return until;
  }
  fail(ip: string): void {
    if (this.fails.hit(ip) !== null) this.blocked.set(ip, this.clock.now() + this.blockMs);
  }
  sweep(): void {
    this.fails.sweep();
    const now = this.clock.now();
    for (const [k, v] of this.blocked) if (now >= v) this.blocked.delete(k);
  }
}

export class Limiter {
  readonly preAuth: FixedWindow;
  readonly authFail: AuthFailureGuard;
  readonly ticket: FixedWindow;
  readonly messageHuman: TokenBucket;
  readonly search: FixedWindow;
  readonly refs: FixedWindow;
  readonly uploadsInFlight = new Map<string, number>();
  readonly typing: FixedWindow;

  constructor(clock: Clock) {
    this.preAuth = new FixedWindow(300, 60_000, clock);
    this.authFail = new AuthFailureGuard(clock);
    this.ticket = new FixedWindow(60, 3600_000, clock);
    this.messageHuman = new TokenBucket(5, 20, clock);
    this.search = new FixedWindow(30, 60_000, clock);
    // 문서·이슈를 열 때마다 부르므로 검색과 따로 세고 넉넉하게 둔다
    this.refs = new FixedWindow(120, 60_000, clock);
    this.typing = new FixedWindow(1, 3000, clock);
  }

  sweep(): void {
    this.preAuth.sweep();
    this.authFail.sweep();
    this.ticket.sweep();
    this.messageHuman.sweep();
    this.search.sweep();
    this.refs.sweep();
    this.typing.sweep();
  }
}
