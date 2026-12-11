// FolioServer 조립: DB 연결, 로그인, HTTP. 서비스 진입점(main)과 시험이 함께 쓴다.
import type { FolioConfig, FolioSecrets } from './config';
import { Db } from './db/pool';
import { AuthService } from './auth/service';
import { authRoutes, type AuthRouteOptions } from './auth/routes';
import { nullLog, startHttp, type LogSink } from './http/server';

export interface FolioServer {
  port: number;
  db: Db;
  auth: AuthService;
  close(): Promise<void>;
}

export async function startFolioServer(cfg: FolioConfig, secrets: FolioSecrets, opts: { log?: LogSink; limits?: AuthRouteOptions } = {}): Promise<FolioServer> {
  const log = opts.log ?? nullLog;
  const db = new Db(secrets.dbUrl);
  await db.query('select 1');
  const auth = new AuthService(db, {
    jwtSecret: secrets.jwtSecret,
    issuer: cfg.issuer,
    accessTtlS: cfg.auth.access_ttl_s,
    refreshReuseS: cfg.auth.refresh_reuse_s,
    sessionMaxDays: cfg.auth.session_max_days,
    passwordMin: cfg.auth.password_min,
    magiclinkTtlS: cfg.auth.magiclink_ttl_s,
  });
  const ar = authRoutes(auth, opts.limits);
  let http;
  try {
    http = await startHttp({
      host: cfg.listen.host,
      port: cfg.listen.port,
      anonKey: cfg.anon_key,
      postgrestUrl: cfg.postgrest_url,
      corsOrigins: cfg.cors_origins,
      routes: { '/auth/v1': ar.handler },
      log,
    });
  } catch (e) {
    await db.close();
    throw e;
  }
  const timer = setInterval(() => {
    ar.sweep();
    auth.sweep().catch((e: unknown) => log.warn('auth sweep failed', { err: e instanceof Error ? e.message : String(e) }));
  }, 10 * 60_000);
  timer.unref();
  log.info('folio server listening', { port: http.port });
  return {
    port: http.port,
    db,
    auth,
    async close() {
      clearInterval(timer);
      await http.close();
      await db.close();
    },
  };
}
