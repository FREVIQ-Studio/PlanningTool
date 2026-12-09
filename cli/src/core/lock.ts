// 갱신 잠금: 배타 생성 파일(30초 만료, 소유 PID 기록) (docs/DESIGN-ai-cli.md 5.3)
import { mkdirSync, openSync, closeSync, writeSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { PtError } from './errors';

const STALE_MS = 30_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

export async function withFileLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  mkdirSync(dirname(path), { recursive: true });
  const deadline = Date.now() + STALE_MS;
  let fd: number | null = null;
  while (fd === null) {
    try {
      fd = openSync(path, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        const st = statSync(path);
        const owner = JSON.parse(readFileSync(path, 'utf8') || '{}') as { pid?: number };
        if (Date.now() - st.mtimeMs > STALE_MS || (owner.pid && !alive(owner.pid))) rmSync(path, { force: true });
      } catch { /* 다른 프로세스가 막 지웠다 */ }
      if (Date.now() > deadline) throw new PtError('INTERNAL', '로그인 잠금을 30초 안에 얻지 못했습니다. 다른 pt 실행이 끝났는지 확인하세요.');
      await sleep(50 + Math.random() * 100);
    }
  }
  try {
    return await fn();
  } finally {
    closeSync(fd);
    rmSync(path, { force: true });
  }
}
