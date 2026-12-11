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
//   version
//
// 출력은 JSON 한 줄이다(운영 스크립트가 읽는다). 비밀은 출력하지 않는다.
import { loadConfigFile } from './config';
import { openDb } from './db/db';
import { integrity, prepareRestore, pruneSnapshots, snapshot } from './ops/maintenance';
import { SERVER_VERSION } from './version';
import { watchParent } from './ops/parent';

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

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  switch (cmd) {
    case 'version':
    case '--version':
      out({ ok: true, version: SERVER_VERSION, node: process.versions.node, sqlite: process.versions.sqlite ?? null });
      return 0;
    case 'check-config': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'));
      out({ ok: true, data_dir: cfg.paths.data, listen: cfg.listen, aud: cfg.aud, kids: cfg.ticket_public_keys.map((k) => k.kid), proxy_secret: cfg.proxySecret !== null });
      return 0;
    }
    case 'migrate': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'));
      const db = openDb(cfg.paths.db, cfg.workspace_name);
      const v = db.get<{ v: number }>('select max(version) as v from schema_migrations')!.v;
      db.close();
      out({ ok: true, schema_version: v });
      return 0;
    }
    case 'snapshot': {
      const cfg = loadConfigFile(need(arg(args, '--config'), '--config'));
      const db = openDb(cfg.paths.db, cfg.workspace_name);
      try {
        const dest = arg(args, '--out') ?? cfg.paths.backupsLocal;
        const s = await snapshot(db, dest);
        if (!arg(args, '--out')) pruneSnapshots(dest, cfg.snapshot_keep);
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
    default:
      process.stderr.write('사용법: folio-messenger <serve|check-config|migrate|snapshot|integrity|prepare-restore|version> …\n');
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (e: unknown) => {
    out({ ok: false, error: e instanceof Error ? e.message : String(e) });
    process.exitCode = 1;
  },
);
