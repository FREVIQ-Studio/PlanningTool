// PC별 전송량 예산 (docs/DESIGN-ai-cli.md 6.3). 프로세스별 추가 전용 파일에 쓰고 합산한다.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, loadConfig } from './config';
import { PtError } from './errors';

const MB = 1024 * 1024;
const today = () => new Date().toISOString().slice(0, 10);
const dir = () => join(dataDir(), 'usage');

class Egress {
  private bytes = 0;
  private flushed = 0;
  add(n: number) { this.bytes += n; }
  get current() { return this.bytes; }
  flush() {
    const delta = this.bytes - this.flushed;
    if (delta <= 0) return;
    try {
      mkdirSync(dir(), { recursive: true });
      appendFileSync(join(dir(), `${today()}-${process.pid}.log`), `${delta}\n`);
      this.flushed = this.bytes;
    } catch { /* 집계 실패는 명령을 막지 않는다 */ }
  }
  todayTotal(): number {
    let sum = this.bytes - this.flushed;
    try {
      const prefix = `${today()}-`;
      for (const f of readdirSync(dir())) {
        const p = join(dir(), f);
        if (!f.startsWith(prefix)) {
          if (Date.now() - statSync(p).mtimeMs > 7 * 86400_000) rmSync(p, { force: true });
          continue;
        }
        for (const line of readFileSync(p, 'utf8').split('\n')) sum += Number(line) || 0;
      }
    } catch { /* 처음 실행 */ }
    return sum;
  }
  limits() {
    const s = loadConfig().settings ?? {};
    return { warn: (s.egress_warn_mb ?? 50) * MB, block: (s.egress_block_mb ?? 100) * MB };
  }
  // 일괄(--all·내보내기) 전에·도중에 부른다
  checkBulk(nextCursor?: string | null) {
    const { block } = this.limits();
    const total = this.todayTotal();
    if (total >= block) {
      throw new PtError('LIMIT', `이 PC의 오늘 전송량 예산(${Math.round(block / MB)}MB)을 넘었습니다. 범위를 좁히거나 내일 다시 하세요.`, {
        reason: 'egress', details: { used_mb: +(total / MB).toFixed(1), next_cursor: nextCursor ?? null },
      });
    }
  }
  warning(): string | null {
    const { warn } = this.limits();
    const total = this.todayTotal();
    return total >= warn ? `이 PC의 오늘 전송량이 ${(total / MB).toFixed(1)}MB입니다(경고 기준 ${Math.round(warn / MB)}MB).` : null;
  }
}

export const egress = new Egress();
