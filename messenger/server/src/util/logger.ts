// 로그 (설계 3.5): JSON 한 줄, 날짜별 파일, 30일 보관, 합계 500MB 상한.
// 남기는 것: 시각, 요청 ID, 사용자 ID, 경로, 상태, 걸린 시간, 오류 코드.
// 남기지 않는 것: 메시지 본문, 파일 이름, 토큰, 티켓, 검색어. 호출부는 이런 값을 넘기지 않는다.
// 마지막 방어로 fm_sess_ 모양과 긴 base64url 덩어리를 가린다.
import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { SESSION_TOKEN_RE } from '@folio/messenger-protocol';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, string | number | boolean | null | undefined>;

export interface Logger {
  log(level: LogLevel, event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  prune(): void;
}

const LONG_B64 = /[A-Za-z0-9_-]{60,}/g;

export function redact(s: string): string {
  return s.replace(SESSION_TOKEN_RE, 'fm_sess_[redacted]').replace(LONG_B64, '[redacted]');
}

export interface LoggerOptions {
  dir: string | null;
  /** 콘솔에도 쓴다(서비스 래퍼가 stdout을 받는다) */
  console: boolean;
  retentionDays?: number;
  maxTotalBytes?: number;
  minLevel?: LogLevel;
  /** 파일 이름 앞부분(<prefix>-YYYY-MM-DD.log). 기본 messenger */
  prefix?: string;
}

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createLogger(opts: LoggerOptions): Logger {
  const min = RANK[opts.minLevel ?? 'info'];
  const prefix = opts.prefix ?? 'messenger';
  if (opts.dir) mkdirSync(opts.dir, { recursive: true });
  const write = (level: LogLevel, event: string, fields: LogFields = {}) => {
    if (RANK[level] < min) return;
    const rec: Record<string, unknown> = { ts: new Date().toISOString(), level, event };
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) rec[k] = typeof v === 'string' ? redact(v) : v;
    const line = JSON.stringify(rec) + '\n';
    if (opts.console) (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line);
    if (opts.dir) {
      try {
        appendFileSync(join(opts.dir, `${prefix}-${rec.ts!.toString().slice(0, 10)}.log`), line);
      } catch {
        /* 로그 실패로 요청을 망치지 않는다 */
      }
    }
  };
  const logger: Logger = {
    log: write,
    info: (e, f) => write('info', e, f),
    warn: (e, f) => write('warn', e, f),
    error: (e, f) => write('error', e, f),
    prune() {
      if (!opts.dir) return;
      const days = opts.retentionDays ?? 30;
      const cap = opts.maxTotalBytes ?? 500 * 1024 * 1024;
      const cutoff = Date.now() - days * 86400_000;
      let files: { p: string; m: number; s: number }[] = [];
      try {
        files = readdirSync(opts.dir)
          .filter((n) => n.startsWith(`${prefix}-`) && /-\d{4}-\d{2}-\d{2}\.log$/.test(n))
          .map((n) => {
            const p = join(opts.dir!, n);
            const st = statSync(p);
            return { p, m: st.mtimeMs, s: st.size };
          })
          .sort((a, b) => a.m - b.m);
      } catch {
        return;
      }
      let total = files.reduce((a, f) => a + f.s, 0);
      for (const f of files) {
        if (f.m < cutoff || total > cap) {
          try {
            unlinkSync(f.p);
            total -= f.s;
          } catch {
            /* 다음에 */
          }
        }
      }
    },
  };
  return logger;
}

export const nullLogger: Logger = { log() {}, info() {}, warn() {}, error() {}, prune() {} };
