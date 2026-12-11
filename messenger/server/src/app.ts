// 서버 조립: DB(마이그레이션) → 기본 채널 → 허브 → HTTP. 시험은 이것을 같은 프로세스에서 띄운다.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { WS_CLOSE } from '@folio/messenger-protocol';
import type { ResolvedConfig } from './config';
import { systemClock, type AppContext, type Clock } from './context';
import { openDb } from './db/db';
import { KeyRing } from './auth/signed';
import { Limiter } from './ratelimit';
import { Hub } from './realtime/hub';
import { createHttpServer, type HttpServer } from './http/server';
import { ensureDefaultChannel } from './services/channels';
import { scheduleJobs } from './ops/maintenance';
import { scheduleVoiceReconcile } from './services/voice';
import { createLogger, type Logger } from './util/logger';
import { SERVER_VERSION } from './version';

export interface App {
  ctx: AppContext;
  hub: Hub;
  http: HttpServer;
  port: number;
  stop(): Promise<void>;
}

export interface AppOptions {
  clock?: Clock;
  logger?: Logger;
  /** 매시간 작업(스냅샷·정리) 타이머. 시험에서는 끈다 */
  jobs?: boolean;
  /** 데이터 폴더 잠금(중복 실행 방지) */
  instanceLock?: boolean;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 데이터 폴더 잠금 파일(설계 3.4 중복 실행 방지). 두 번째 프로세스는 바로 끝난다 */
function takeLock(path: string): () => void {
  let pid = 0;
  try {
    pid = Number(readFileSync(path, 'utf8').trim()) || 0;
  } catch {
    /* 없음 */
  }
  if (pid && pid !== process.pid && pidAlive(pid)) throw new Error(`다른 메신저 프로세스(pid ${pid})가 이 데이터 폴더를 쓰고 있습니다.`);
  writeFileSync(path, String(process.pid));
  return () => {
    try {
      if (readFileSync(path, 'utf8') === String(process.pid)) unlinkSync(path);
    } catch {
      /* 없음 */
    }
  };
}

export async function startApp(config: ResolvedConfig, opts: AppOptions = {}): Promise<App> {
  mkdirSync(config.paths.data, { recursive: true });
  const unlock = opts.instanceLock === false ? () => {} : takeLock(config.paths.instanceLock);
  const log = opts.logger ?? createLogger({ dir: config.paths.logs, console: config.log_console });
  for (const p of [config.paths.files, config.paths.tmp, config.paths.backupsLocal]) mkdirSync(p, { recursive: true });
  const db = openDb(config.paths.db, config.workspace_name);
  const clock = opts.clock ?? systemClock;
  const hub = new Hub();
  const ctx: AppContext = {
    config,
    db,
    log,
    clock,
    keys: new KeyRing(config.ticket_public_keys),
    limiter: new Limiter(clock),
    sink: hub,
    version: SERVER_VERSION,
    startedAt: clock.now(),
    errors: [],
  };
  hub.attach(ctx);
  ensureDefaultChannel(ctx);
  const http = createHttpServer(ctx, hub);
  const { port } = await http.listen();
  const stopJobs = opts.jobs === false ? () => {} : scheduleJobs(ctx);
  const stopVoice = opts.jobs === false ? () => {} : scheduleVoiceReconcile(ctx);
  log.info('server.start', { version: SERVER_VERSION, port, pid: process.pid });
  let stopped = false;
  return {
    ctx,
    hub,
    http,
    port,
    async stop() {
      if (stopped) return;
      stopped = true;
      stopJobs();
      stopVoice();
      hub.shutdown();
      await http.close();
      db.close();
      unlock();
      log.info('server.stop', { code: WS_CLOSE.SERVER_RESTART });
    },
  };
}
