// FolioServer 진입점. 서비스 등록·설치는 설치 PR(설계 8장)에서 붙인다.
//   serve --config <folio.json>
import { createLogger, type LogFields } from '../../server/src/util/logger';
import { loadFolioConfig, readSecrets, resolveFrom } from './config';
import { startFolioServer } from './server';
import type { LogSink } from './http/server';

const fields = (f?: Record<string, unknown>): LogFields => {
  const out: LogFields = {};
  for (const [k, v] of Object.entries(f ?? {})) out[k] = v === null || ['string', 'number', 'boolean'].includes(typeof v) ? (v as LogFields[string]) : String(v);
  return out;
};

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  const at = args.indexOf('--config');
  const path = at >= 0 ? args[at + 1] : undefined;
  if (cmd !== 'serve' || !path) {
    process.stderr.write('사용법: folio-server serve --config <folio.json>\n');
    return 2;
  }
  const { cfg, base } = loadFolioConfig(path);
  cfg.storage_dir = resolveFrom(base, cfg.storage_dir);
  if (cfg.log_dir) cfg.log_dir = resolveFrom(base, cfg.log_dir);
  const logger = createLogger({ dir: cfg.log_dir, console: true, prefix: 'folio' });
  const log: LogSink = { info: (m, f) => logger.info(m, fields(f)), warn: (m, f) => logger.warn(m, fields(f)), error: (m, f) => logger.error(m, fields(f)) };
  const srv = await startFolioServer(cfg, readSecrets(cfg, base), { log });
  await new Promise<void>((resolve) => {
    const stop = (sig: string) => { log.info('server.signal', { sig }); resolve(); };
    process.once('SIGINT', () => stop('SIGINT'));
    process.once('SIGTERM', () => stop('SIGTERM'));
  });
  await srv.close();
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    process.stderr.write(`folio-server: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  },
);
