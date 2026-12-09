// pt / planningtool 진입점
import { parseArgv, resolveGlobals } from './argv';
import { failure, CLI_VERSION } from './core/envelope';
import { renderTable } from './core/output';
import { PtError } from './core/errors';
import { runCommand } from './run';

function write(text: string): Promise<void> {
  return new Promise((resolve) => { if (!process.stdout.write(text)) process.stdout.once('drain', resolve); else resolve(); });
}

export async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgv(argv);
  } catch (e) {
    const r = failure('parse', e, { request_id: null, duration_ms: 0, cli_version: CLI_VERSION, server: null, profile: null });
    await write(JSON.stringify(r.envelope) + '\n');
    return r.exit;
  }
  if (!parsed.words.length && !argv.includes('--version')) {
    parsed = parseArgv(['help', ...argv]);
  } else if (argv[0] === '--version' || argv[0] === '-v') {
    parsed = parseArgv(['version', ...argv.slice(1)]);
  } else if (parsed.help) {
    parsed = parseArgv(['help', ...parsed.name.split('.'), ...(argv.includes('--json') ? ['--json'] : [])]);
  }
  const g = resolveGlobals(parsed.globals, 'cli');
  if (parsed.name === 'mcp.serve') g.format = 'json';
  const r = await runCommand(parsed.name, parsed.args, g);
  if (parsed.name === 'mcp.serve' && r.envelope.ok) return 0;
  if (g.format === 'json') await write(JSON.stringify(r.envelope) + '\n');
  else await write(renderTable(r.envelope, g.format === 'md'));
  if (!r.envelope.ok && !g.quiet && g.format === 'json' && process.stderr.isTTY) {
    const err = r.envelope.error as { code: string; message: string };
    process.stderr.write(`오류 ${err.code}: ${err.message}\n`);
  }
  return r.exit;
}

process.on('unhandledRejection', (e) => {
  const r = failure('internal', e instanceof PtError ? e : new PtError('INTERNAL', String((e as Error)?.message ?? e)), { request_id: null, duration_ms: 0, cli_version: CLI_VERSION, server: null, profile: null });
  process.stdout.write(JSON.stringify(r.envelope) + '\n');
  process.exit(1);
});

if (!process.env.PT_NO_MAIN) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
