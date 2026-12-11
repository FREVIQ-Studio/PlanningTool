// folio-messenger.exe <하위 명령> (설계 12.1: 판단이 들어가는 일은 실행 파일 안에 둔다)
//
//   serve --config <config.json> [--exit-with-parent]
//                                                서버 실행(서비스 FolioMessenger). WinSW 아래에서는 --exit-with-parent:
//                                                감싸개가 강제 종료되면 Node가 고아로 남으므로(0단계 결과 4) 부모가 사라지면 멈춘다
//   check-config --config <config.json>          설정 검증(JSON 한 줄 출력, 실패 시 종료 코드 1)
//   migrate --config <config.json>               DB 만들기·마이그레이션만
//   snapshot --config <config.json> [--out DIR]  온라인 스냅샷(서버가 돌고 있어도 된다). 기본 <data>\backups\local
//   integrity <db 경로>                          integrity_check + FTS 색인 + 외래 키 검사
//   prepare-restore <db 경로>                    복구 준비: 세션·티켓 비우기, instance_epoch 새로(서비스 멈춘 뒤)
//   version                                      {ok, version, schema, node, sqlite}
//
// 백업·복구·업데이트 (설계 12.5, 12.6, 12.8; 설치 계약 messenger/installer/README.md). 암호는 표준 입력 첫 줄로만 받는다.
//   backup-service --config <p> [--exit-with-parent] [--once]   서비스 FolioMessengerBackup: 매일 backup.daily_at, run-now.json은 5초 안에
//   backup-keygen --recovery-out <p> --passphrase-stdin         {public_key}. 파일이 있으면 실패
//   backup-key-info --recovery <p> --passphrase-stdin           {public_key}. 암호가 틀리면 종료 코드 3
//   backup-verify --config <p> --latest --passphrase-stdin      {checked}
//   backup-list --config <p>                                    {dates}
//   restore --config <p> --date <d> --target <빈 폴더> --caddy-data <p> --passphrase-stdin   {files}
//   verify-release --zip <p> --sig <p>                          {ok}
//   rollback-info --config <p> --snapshot <db 사본>             {messages_since, schema_changed}
//
// Folio 서버(docs/design/folio-server-design.md): folio-serve, folio-check-config, folio-db-passwords, folio-db-migrate,
// folio-restore-db, folio-dump-db. 설명은 messenger/folio/src/ops/cli.ts
//
// 클라우드 → 서버 PC 데이터 옮기기(설계 6.2, ops/folio-migrate.ts):
//   folio-export-cloud (--env-dir <d> | --src-url-file <f> [--src-ca <f>]) --pg-bin <d> --out <새 폴더> [--files-dir <d>]
//                                                               {out, tables, rows, files, bytes}. 원본은 읽기만 한다
//   folio-cloud-unchanged (--env-dir <d> | --src-url-file <f> [--src-ca <f>]) --export <d>       {ok, export_max, now_max}. 덤프 뒤 새 쓰기가 있으면 종료 코드 5
//   folio-load-export --admin-url-file <f> --pg-bin <d> --export <d> --storage-dir <d> [--db folio]   {ok, problems}
//   folio-check-export --admin-url-file <f> --pg-bin <d> --export <d> --storage-dir <d> [--db folio]  넣은 뒤 다시 점검만
//   folio-make-bundle --admin-url-file <f> --pg-bin <d> --export <d> --storage-dir <d> --recipient <age1…> --out <새 폴더> [--db folio]
//   folio-import --bundle <d> --recovery <recovery-key.age> --passphrase-stdin --admin-url-file <f> --pg-bin <d>
//                --bootstrap <sql> --storage-dir <d> --work <d> [--db folio]       {ok, problems, previous}. 점검 실패면 종료 코드 5
//
// 출력은 JSON 한 줄이다(운영 스크립트가 읽는다). 실패면 {ok:false, error}와 0 아닌 종료 코드. 비밀은 출력하지 않는다.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfigFile } from './config';
import { KeyRing } from './auth/signed';

// 프록시 비밀은 serve(메신저 서비스 계정)와 check-config(관리자)만 읽는다
const NO_SECRET = { proxySecret: false } as const;
import { openDb } from './db/db';
import { integrity, prepareRestore, pruneSnapshots, snapshot } from './ops/maintenance';
import { SERVER_VERSION } from './version';
import { watchParent } from './ops/parent';
import {
  BackupError, LATEST_SCHEMA, backupService, keyInfo, keygen, listBackups, readPassphraseStdin, restore, rollbackInfo, verifyBackup,
} from './ops/backup';
import { ReleaseError, verifyReleaseFile } from './ops/release';
import { createLogger } from './util/logger';

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function out(v: unknown): void {
  process.stdout.write(JSON.stringify(v) + '\n');
}

function need(v: string | undefined, what: string): string {
  if (!v) throw new Error(`${what}이(가) 필요합니다.`);
  return v;
}

/** Folio DB 접속(관리자 주소 파일, pg 도구, DB 이름) */
function folioDbArgs(args: string[]): { adminUrl: string; pgBin: string; dbName: string } {
  return {
    adminUrl: readFileSync(need(arg(args, '--admin-url-file'), '--admin-url-file'), 'utf8').trim(),
    pgBin: need(arg(args, '--pg-bin'), '--pg-bin'),
    dbName: arg(args, '--db') ?? 'folio',
  };
}

/** 개발 PC의 .env·.env.local 값(출력하지 않는다). 이전 도구의 원본 접속 정보만 쓴다 */
function readEnvFiles(dir: string): Record<string, string> {
  const outEnv: Record<string, string> = {};
  for (const name of ['.env', '.env.local']) {
    const p = join(dir, name);
    if (!existsSync(p)) continue;
    for (const raw of readFileSync(p, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      const eq = line.indexOf('=');
      if (!line || line.startsWith('#') || eq < 0) continue;
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (v !== '') outEnv[line.slice(0, eq).trim()] = v;
    }
  }
  return outEnv;
}

/** --passphrase-stdin이 있어야 한다. 암호는 표준 입력 첫 줄에서만 읽는다 */
function passphrase(args: string[]): string {
  if (!args.includes('--passphrase-stdin')) throw new BackupError('백업 암호는 --passphrase-stdin으로 표준 입력에서만 받습니다.');
  return readPassphraseStdin();
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  switch (cmd) {
    case 'version':
    case '--version':
      out({ ok: true, version: SERVER_VERSION, schema: LATEST_SCHEMA, node: process.versions.node, sqlite: process.versions.sqlite ?? null });
      return 0;
    case 'backup-keygen': {
      const pass = passphrase(args);
      out({ ok: true, ...keygen(need(arg(args, '--recovery-out'), '--recovery-out'), pass) });
      return 0;
    }
    case 'backup-key-info': {
      const pass = passphrase(args);
      out({ ok: true, ...keyInfo(need(arg(args, '--recovery'), '--recovery'), pass) });
      return 0;
    }
    case 'backup-list': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'), NO_SECRET);
      out({ ok: true, ...listBackups(cfg) });
      return 0;
    }
    case 'backup-verify': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'), NO_SECRET);
      const pass = passphrase(args);
      out({ ok: true, ...verifyBackup(cfg, pass, arg(args, '--date') ?? 'latest') });
      return 0;
    }
    case 'restore': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'), NO_SECRET);
      const pass = passphrase(args);
      out({ ok: true, ...restore(cfg, {
        date: need(arg(args, '--date'), '--date'), target: need(arg(args, '--target'), '--target'),
        caddyData: arg(args, '--caddy-data') ?? cfg.paths.caddyData, passphrase: pass,
      }) });
      return 0;
    }
    case 'rollback-info': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'), NO_SECRET);
      out({ ok: true, ...rollbackInfo(cfg, need(arg(args, '--snapshot'), '--snapshot')) });
      return 0;
    }
    case 'verify-release': {
      const r = verifyReleaseFile(need(arg(args, '--zip') ?? args[0], '--zip'), need(arg(args, '--sig') ?? args[1], '--sig'));
      out({ ok: true, trusted_comment: r.trusted_comment });
      return 0;
    }
    case 'backup-service': {
      const configPath = need(arg(args, '--config'), '--config');
      const cfg = loadConfigFile(configPath, NO_SECRET);
      // --once는 표준 출력에 결과 JSON 한 개만 쓰므로 콘솔 로그를 끈다
      const log = createLogger({ dir: cfg.paths.backupLogs, prefix: 'backup', console: cfg.log_console && !args.includes('--once') });
      const ac = new AbortController();
      const stop = (sig: string) => {
        log.info('backup.signal', { sig });
        ac.abort();
      };
      process.on('SIGINT', () => stop('SIGINT'));
      process.on('SIGTERM', () => stop('SIGTERM'));
      process.on('SIGBREAK', () => stop('SIGBREAK'));
      if (args.includes('--exit-with-parent')) watchParent(process.ppid, () => stop('parent_gone'));
      log.info('backup.start', { version: SERVER_VERSION, once: args.includes('--once'), daily_at: cfg.backup.daily_at });
      await backupService(cfg, { configPath, once: args.includes('--once'), log, signal: ac.signal });
      if (args.includes('--once')) {
        const last = (await import('./ops/backup')).readLastBackup(cfg);
        out({ ok: !!last?.ok, ...(last ?? {}) });
        return last?.ok ? 0 : 1;
      }
      return 0;
    }
    case 'check-config': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'));
      new KeyRing(cfg.ticket_public_keys); // serve와 같이 키를 읽어 본다(형식이 틀리면 여기서 실패)
      out({ ok: true, data_dir: cfg.paths.data, listen: cfg.listen, aud: cfg.aud, kids: cfg.ticket_public_keys.map((k) => k.kid), proxy_secret: cfg.proxySecret !== null });
      return 0;
    }
    case 'migrate': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'), NO_SECRET);
      const db = openDb(cfg.paths.db, cfg.workspace_name);
      const v = db.get<{ v: number }>('select max(version) as v from schema_migrations')!.v;
      db.close();
      out({ ok: true, schema_version: v });
      return 0;
    }
    case 'snapshot': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'), NO_SECRET);
      const db = openDb(cfg.paths.db, cfg.workspace_name);
      try {
        const dest = arg(args, '--out') ?? cfg.paths.backupsLocal;
        const s = await snapshot(db, dest);
        if (!arg(args, '--out')) pruneSnapshots(dest, cfg.backup.local_keep ?? cfg.snapshot_keep);
        out({ ok: true, ...s });
      } finally {
        db.raw.close();
      }
      return 0;
    }
    case 'integrity': {
      const r = integrity(need(args[0], 'DB 경로'));
      out(r);
      return r.ok ? 0 : 1;
    }
    case 'prepare-restore': {
      out({ ok: true, ...prepareRestore(need(args[0], 'DB 경로')) });
      return 0;
    }
    case 'serve': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'));
      const { startApp } = await import('./app');
      const app = await startApp(cfg);
      let stopping = false;
      const stop = (sig: string) => {
        if (stopping) return;
        stopping = true;
        app.ctx.log.info('server.signal', { sig });
        app.stop().then(() => process.exit(0), () => process.exit(1));
        setTimeout(() => process.exit(1), 15_000).unref();
      };
      // WinSW는 중지 때 Ctrl+C(SIGINT)를 보낸다
      process.on('SIGINT', () => stop('SIGINT'));
      process.on('SIGTERM', () => stop('SIGTERM'));
      process.on('SIGBREAK', () => stop('SIGBREAK'));
      process.on('uncaughtException', (e) => {
        app.ctx.log.error('uncaught', { err: e.message });
      });
      if (args.includes('--exit-with-parent')) watchParent(process.ppid, () => stop('parent_gone'));
      return -1; // 계속 돈다
    }
    case 'folio-export-cloud': {
      const m = await import('./ops/folio-migrate');
      const envDir = arg(args, '--env-dir');
      const env = envDir ? readEnvFiles(envDir) : {};
      const srcUrl = envDir ? need(env.SUPABASE_DB_URL, 'SUPABASE_DB_URL') : readFileSync(need(arg(args, '--src-url-file'), '--src-url-file'), 'utf8').trim();
      const caFile = arg(args, '--src-ca') ?? (env.SUPABASE_DB_CA || undefined);
      const filesDir = arg(args, '--files-dir');
      const files = filesDir
        ? { kind: 'dir' as const, dir: filesDir }
        : {
          kind: 'supabase' as const, url: need(env.VITE_SUPABASE_URL, 'VITE_SUPABASE_URL'), key: need(env.VITE_SUPABASE_PUBLISHABLE_KEY, 'VITE_SUPABASE_PUBLISHABLE_KEY'),
          email: need(env.BACKUP_USER_EMAIL, 'BACKUP_USER_EMAIL'), password: need(env.BACKUP_USER_PASSWORD, 'BACKUP_USER_PASSWORD'),
        };
      out({ ok: true, ...(await m.exportCloud({ srcUrl, caFile, pgBin: need(arg(args, '--pg-bin'), '--pg-bin'), out: need(arg(args, '--out'), '--out'), files })) });
      return 0;
    }
    case 'folio-cloud-unchanged': {
      const m = await import('./ops/folio-migrate');
      const envDir = arg(args, '--env-dir');
      const env = envDir ? readEnvFiles(envDir) : {};
      const srcUrl = envDir ? need(env.SUPABASE_DB_URL, 'SUPABASE_DB_URL') : readFileSync(need(arg(args, '--src-url-file'), '--src-url-file'), 'utf8').trim();
      const r = await m.cloudUnchanged({ srcUrl, caFile: arg(args, '--src-ca') ?? (env.SUPABASE_DB_CA || undefined), exportDir: need(arg(args, '--export'), '--export') });
      out(r);
      return r.ok ? 0 : 5;
    }
    case 'folio-load-export': {
      const m = await import('./ops/folio-migrate');
      const r = await m.loadExport({ ...folioDbArgs(args), exportDir: need(arg(args, '--export'), '--export'), storageDir: need(arg(args, '--storage-dir'), '--storage-dir') });
      out(r);
      return r.ok ? 0 : 5;
    }
    case 'folio-check-export': {
      const m = await import('./ops/folio-migrate');
      const r = await m.checkExport({ ...folioDbArgs(args), exportDir: need(arg(args, '--export'), '--export'), storageDir: need(arg(args, '--storage-dir'), '--storage-dir') });
      out(r);
      return r.ok ? 0 : 5;
    }
    case 'folio-make-bundle': {
      const m = await import('./ops/folio-migrate');
      out({ ok: true, ...(await m.makeBundle({
        ...folioDbArgs(args), exportDir: need(arg(args, '--export'), '--export'), storageDir: need(arg(args, '--storage-dir'), '--storage-dir'),
        recipient: need(arg(args, '--recipient'), '--recipient'), out: need(arg(args, '--out'), '--out'),
      })) });
      return 0;
    }
    case 'folio-import': {
      const m = await import('./ops/folio-migrate');
      const pass = passphrase(args);
      const { openRecovery } = await import('./ops/backup');
      const { priv } = openRecovery(need(arg(args, '--recovery'), '--recovery'), pass);
      const r = await m.importBundle({
        ...folioDbArgs(args), bundle: need(arg(args, '--bundle'), '--bundle'), priv,
        bootstrapSql: readFileSync(need(arg(args, '--bootstrap'), '--bootstrap'), 'utf8'),
        storageDir: need(arg(args, '--storage-dir'), '--storage-dir'), work: need(arg(args, '--work'), '--work'),
      });
      out(r);
      return r.ok ? 0 : 5;
    }
    default: {
      if (cmd?.startsWith('folio-')) {
        const { runFolioCommand } = await import('../../folio/src/ops/cli');
        const code = await runFolioCommand(cmd, args, { watchParent: (onGone) => watchParent(process.ppid, onGone) });
        if (code !== null) return code;
      }
      process.stderr.write('사용법: folio-messenger <serve|backup-service|check-config|migrate|snapshot|integrity|prepare-restore|backup-keygen|backup-key-info|backup-verify|backup-list|restore|verify-release|rollback-info|version|folio-…> …\n');
      return 2;
    }
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (e: unknown) => {
    out({ ok: false, error: e instanceof Error ? e.message : String(e) });
    process.exitCode = e instanceof BackupError ? e.exitCode : e instanceof ReleaseError ? 4 : 1;
  },
);
