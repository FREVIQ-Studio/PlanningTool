// FolioServer 조립: DB 연결, 로그인, HTTP. 서비스 진입점(main)과 시험이 함께 쓴다.
import type { FolioConfig, FolioSecrets } from './config';
import { Db } from './db/pool';
import { AuthService } from './auth/service';
import { authRoutes, type AuthRouteOptions } from './auth/routes';
import { nullLog, startHttp, type LogSink } from './http/server';
import { Store } from './storage/store';
import { storageRoutes } from './storage/routes';
import { functionRoutes } from './functions/routes';
import { RealtimeHub } from './realtime/hub';

export interface FolioServer {
  port: number;
  db: Db;
  auth: AuthService;
  store: Store;
  realtime: RealtimeHub;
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
  const store = new Store(db, cfg.storage_dir, log);
  const tk = cfg.functions.messenger_ticket;
  const fn = functionRoutes(db, auth, { ticket: tk && secrets.ticketPrivateKey ? { privateKey: secrets.ticketPrivateKey, kid: tk.kid, aud: tk.aud } : null, log });
  const realtime = new RealtimeHub(secrets.dbUrl, auth, log);
  let http;
  try {
    await store.init();
    await store.reconcile();
    await realtime.start();
    http = await startHttp({
      host: cfg.listen.host,
      port: cfg.listen.port,
      anonKey: cfg.anon_key,
      postgrestUrl: cfg.postgrest_url,
      corsOrigins: cfg.cors_origins,
      routes: { '/auth/v1': ar.handler, '/storage/v1': storageRoutes(store, auth), '/functions/v1': fn },
      upgrades: { '/realtime/v1/websocket': (req, socket, url) => realtime.upgrade(req, socket, url) },
      log,
    });
  } catch (e) {
    await realtime.close();
    await db.close();
    throw e;
  }
  const timer = setInterval(() => {
    ar.sweep();
    auth.sweep().catch((e: unknown) => log.warn('auth sweep failed', { err: e instanceof Error ? e.message : String(e) }));
  }, 10 * 60_000);
  timer.unref();
  // 첨부 맞추기: 시작 때와 하루 한 번
  const daily = setInterval(() => {
    store.reconcile().catch((e: unknown) => log.warn('storage reconcile failed', { err: e instanceof Error ? e.message : String(e) }));
  }, 24 * 3600_000);
  daily.unref();
  log.info('folio server listening', { port: http.port });
  return {
    port: http.port,
    db,
    auth,
    store,
    realtime,
    async close() {
      clearInterval(timer);
      clearInterval(daily);
      await realtime.close();
      await http.close();
      await db.close();
    },
  };
}
