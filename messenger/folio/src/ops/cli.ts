// folio-messenger.exe의 Folio 하위 명령(설계 5, 6). 설치·운영 스크립트가 부른다. 출력은 JSON 한 줄, 비밀은 출력하지 않는다.
//
//   folio-serve --config <folio.json> [--exit-with-parent]       서비스 FolioServer
//   folio-check-config --config <folio.json>                     설정·비밀 파일·저장 폴더 확인 {ok}
//   folio-db-passwords --admin-url-file <f> --secrets-dir <d> [--bootstrap <sql>] [--db folio]
//                                                                 로그인 역할 비밀번호를 (없으면 만들고) 정한다. --bootstrap이 있으면
//                                                                 먼저 DB를 만들고 부트스트랩해 역할을 둔다(새 클러스터).
//                                                                 <d>\<역할>.url에 접속 주소를 쓴다 {ok, roles, created, db_created}
//   folio-db-migrate --admin-url-file <f> --owner-url-file <f> --bootstrap <sql> --migrations <dir> [--db folio]
//                                                                 DB 만들기 → 부트스트랩 → 마이그레이션 {ok, applied, skipped, created}
//   folio-restore-db --admin-url-file <f> --pg-bin <d> --dump <p> --bootstrap <sql> [--db folio]
//                                                                 덤프로 새 DB를 만들어 바꿔 넣는다 {ok, restored, previous, profiles}
//   folio-dump-db --admin-url-file <f> --pg-bin <d> --out <p> [--db folio]
//                                                                 업데이트 직전 사본(pg_dump -Fc). 파일이 있으면 실패 {ok, bytes}
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { loadFolioConfig, readSecrets, resolveFrom } from '../config';
import { bootstrapDb, dumpDb, LOGIN_ROLES, migrateDb, restoreDb, setRolePasswords, urlWith, type LoginRole } from './dbops';

const arg = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const need = (v: string | undefined, what: string) => {
  if (!v) throw new Error(`${what}이(가) 필요합니다.`);
  return v;
};
const readUrl = (p: string) => readFileSync(p, 'utf8').trim();
const out = (v: unknown) => process.stdout.write(JSON.stringify(v) + '\n');

export const FOLIO_COMMANDS = ['folio-serve', 'folio-check-config', 'folio-db-passwords', 'folio-db-migrate', 'folio-restore-db', 'folio-dump-db'];

/** 처리했으면 종료 코드(-1은 계속 돈다), 모르는 명령이면 null */
export async function runFolioCommand(cmd: string, args: string[], opts: { watchParent?: (onGone: () => void) => void } = {}): Promise<number | null> {
  const db = arg(args, '--db') ?? 'folio';
  switch (cmd) {
    case 'folio-serve': {
      const { cfg, base } = loadFolioConfig(need(arg(args, '--config'), '--config'));
      cfg.storage_dir = resolveFrom(base, cfg.storage_dir);
      if (cfg.log_dir) cfg.log_dir = resolveFrom(base, cfg.log_dir);
      const { createLogger } = await import('../../../server/src/util/logger');
      const { startFolioServer } = await import('../server');
      const logger = createLogger({ dir: cfg.log_dir, console: true, prefix: 'folio' });
      const f = (x?: Record<string, unknown>) => {
        const o: Record<string, string | number | boolean | null> = {};
        for (const [k, v] of Object.entries(x ?? {})) o[k] = v === null || ['string', 'number', 'boolean'].includes(typeof v) ? (v as string) : String(v);
        return o;
      };
      const log = { info: (m: string, x?: Record<string, unknown>) => logger.info(m, f(x)), warn: (m: string, x?: Record<string, unknown>) => logger.warn(m, f(x)), error: (m: string, x?: Record<string, unknown>) => logger.error(m, f(x)) };
      const srv = await startFolioServer(cfg, readSecrets(cfg, base), { log });
      let stopping = false;
      const stop = (sig: string) => {
        if (stopping) return;
        stopping = true;
        log.info('server.signal', { sig });
        srv.close().then(() => process.exit(0), () => process.exit(1));
        setTimeout(() => process.exit(1), 15_000).unref();
      };
      process.on('SIGINT', () => stop('SIGINT'));
      process.on('SIGTERM', () => stop('SIGTERM'));
      process.on('SIGBREAK', () => stop('SIGBREAK'));
      process.on('uncaughtException', (e) => log.error('uncaught', { err: e.message }));
      if (args.includes('--exit-with-parent')) opts.watchParent?.(() => stop('parent_gone'));
      return -1;
    }
    case 'folio-check-config': {
      const { cfg, base } = loadFolioConfig(need(arg(args, '--config'), '--config'));
      const s = readSecrets(cfg, base);
      const dir = resolveFrom(base, cfg.storage_dir);
      if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('저장 폴더가 없습니다.');
      const c = new pg.Client({ connectionString: s.dbUrl });
      await c.connect();
      try {
        await c.query('select 1 from auth.users limit 1');
      } finally {
        await c.end();
      }
      out({ ok: true, ticket: !!s.ticketPrivateKey });
      return 0;
    }
    case 'folio-db-passwords': {
      const adminUrl = readUrl(need(arg(args, '--admin-url-file'), '--admin-url-file'));
      const dir = need(arg(args, '--secrets-dir'), '--secrets-dir');
      const bootstrap = arg(args, '--bootstrap');
      const dbCreated = bootstrap ? await bootstrapDb({ adminUrl, bootstrapSql: readFileSync(bootstrap, 'utf8'), dbName: db }) : false;
      mkdirSync(dir, { recursive: true });
      const pw: Partial<Record<LoginRole, string>> = {};
      const created: string[] = [];
      for (const role of LOGIN_ROLES) {
        const f = join(dir, `${role}.password`);
        if (!existsSync(f)) {
          writeFileSync(f, randomBytes(32).toString('base64url'), { flag: 'wx' });
          created.push(role);
        }
        pw[role] = readFileSync(f, 'utf8').trim();
      }
      const admin = new pg.Client({ connectionString: urlWith(adminUrl, { db: 'postgres' }) });
      await admin.connect();
      try {
        await setRolePasswords(admin, pw);
      } finally {
        await admin.end();
      }
      for (const role of LOGIN_ROLES) writeFileSync(join(dir, `${role}.url`), urlWith(adminUrl, { user: role, password: pw[role]!, db }));
      out({ ok: true, roles: [...LOGIN_ROLES], created, db_created: dbCreated });
      return 0;
    }
    case 'folio-db-migrate': {
      const r = await migrateDb({
        adminUrl: readUrl(need(arg(args, '--admin-url-file'), '--admin-url-file')),
        ownerUrl: readUrl(need(arg(args, '--owner-url-file'), '--owner-url-file')),
        bootstrapSql: readFileSync(need(arg(args, '--bootstrap'), '--bootstrap'), 'utf8'),
        migrationsDir: need(arg(args, '--migrations'), '--migrations'),
        dbName: db,
      });
      out({ ok: true, ...r });
      return 0;
    }
    case 'folio-restore-db': {
      const r = await restoreDb({
        adminUrl: readUrl(need(arg(args, '--admin-url-file'), '--admin-url-file')),
        pgBin: need(arg(args, '--pg-bin'), '--pg-bin'),
        dump: need(arg(args, '--dump'), '--dump'),
        bootstrapSql: readFileSync(need(arg(args, '--bootstrap'), '--bootstrap'), 'utf8'),
        dbName: db,
      });
      out({ ok: true, ...r });
      return 0;
    }
    case 'folio-dump-db': {
      const outPath = need(arg(args, '--out'), '--out');
      if (existsSync(outPath)) throw new Error('사본 파일이 이미 있습니다.');
      const adminUrl = readUrl(need(arg(args, '--admin-url-file'), '--admin-url-file'));
      await dumpDb(need(arg(args, '--pg-bin'), '--pg-bin'), urlWith(adminUrl, { db }), outPath);
      out({ ok: true, bytes: statSync(outPath).size });
      return 0;
    }
    default:
      return null;
  }
}
