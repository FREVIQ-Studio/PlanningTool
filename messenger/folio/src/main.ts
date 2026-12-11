// FolioServer 개발용 진입점(설치본은 folio-messenger.exe folio-serve). 하위 명령은 ops/cli.ts
//   node folio/src/main.ts serve --config <folio.json>
//   node folio/src/main.ts folio-db-migrate …
import { runFolioCommand } from './ops/cli';

const [cmd = '', ...args] = process.argv.slice(2);
runFolioCommand(cmd === 'serve' ? 'folio-serve' : cmd, args).then(
  (code) => {
    if (code === null) {
      process.stderr.write('사용법: main.ts <serve|folio-check-config|folio-db-passwords|folio-db-migrate|folio-restore-db> …\n');
      process.exitCode = 2;
    } else if (code >= 0) process.exitCode = code;
  },
  (e: unknown) => {
    process.stdout.write(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }) + '\n');
    process.exitCode = 1;
  },
);
