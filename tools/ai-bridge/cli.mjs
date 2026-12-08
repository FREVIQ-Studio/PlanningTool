import { readFile } from 'node:fs/promises';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { parseArgs } from 'node:util';
import { bridge } from './core.mjs';
import { BridgeError, publicError } from './errors.mjs';
import { openSession, validateConfig } from './session.mjs';

const usage = `planningtool-ai
  login --url https://<프로젝트> --key <publishable key>
  logout | whoami
  builds [--after <id>] [--limit <수>]
  build <id> [--after <항목 id>] [--limit <수>]
  search <검색어>
  doc <id> [<rev_no>]
  diff <id> <from_rev_no> <to_rev_no>
  create --input <JSON 파일 또는 ->
  save --input <JSON 파일 또는 ->`;

const string = { type: 'string' };
const commands = {
  login: { count: [0], options: { url: string, key: string } },
  logout: { count: [0] },
  whoami: { count: [0] },
  builds: { count: [0], options: { after: string, limit: string } },
  build: { count: [1], options: { after: string, limit: string } },
  search: { count: [1] },
  doc: { count: [1, 2] },
  diff: { count: [3] },
  create: { count: [0], options: { input: string } },
  save: { count: [0], options: { input: string } },
};

const invalid = () => new BridgeError('USAGE', '명령 인자를 확인하세요. 명령 목록은 --help에서 볼 수 있습니다.');

function parse(name, args) {
  const command = Object.hasOwn(commands, name) && commands[name];
  if (!command) throw invalid();
  let result;
  try {
    result = parseArgs({ args, options: command.options, allowPositionals: true, strict: true });
  } catch {
    throw invalid();
  }
  if (!command.count.includes(result.positionals.length)) throw invalid();
  if (name === 'create' || name === 'save') {
    if (!result.values.input) throw invalid();
  }
  return result;
}

function decimal(value) {
  if (!/^\d+$/.test(value)) throw invalid();
  return Number(value);
}

async function promptCredentials() {
  const { stdin, stderr } = process;
  if (!stdin.isTTY || !stderr.isTTY) {
    throw new BridgeError('TTY_REQUIRED', '로그인은 대화형 터미널에서 실행하세요.');
  }
  const email = await new Promise((resolve, reject) => {
    const reader = createInterface({ input: stdin, output: stderr });
    reader.once('close', () => reject(invalid()));
    reader.question('AI 계정 이메일: ', (answer) => {
      resolve(answer.trim());
      reader.close();
    });
  });
  if (!email) throw invalid();
  const password = await new Promise((resolve, reject) => {
    const chars = [];
    const raw = stdin.isRaw;
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stderr.write('비밀번호: ');
    stdin.on('keypress', keypress);
    stdin.resume();

    function finish() {
      stdin.off('keypress', keypress);
      stdin.setRawMode(raw);
      stdin.pause();
      stderr.write('\n');
    }

    function keypress(text, key = {}) {
      if (key.ctrl && ['c', 'd'].includes(key.name)) {
        finish();
        reject(new BridgeError('CANCELLED', '로그인을 취소했습니다.'));
      } else if (key.name === 'return' || key.name === 'enter') {
        finish();
        resolve(chars.join(''));
      } else if (key.name === 'backspace') {
        chars.pop();
      } else if (text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(text)) {
        chars.push(...text);
      }
    }
  });
  if (!password) throw invalid();
  return { email, password };
}

async function readInput(path) {
  try {
    if (path !== '-') return JSON.parse(await readFile(path, 'utf8'));
    process.stdin.setEncoding('utf8');
    let json = '';
    for await (const part of process.stdin) json += part;
    return JSON.parse(json);
  } catch {
    throw new BridgeError('INPUT_FILE', '초안 인자를 담은 JSON을 읽을 수 없습니다.');
  }
}

async function main([name, ...args]) {
  if (!name || name === '--help' || name === '-h') {
    process.stdout.write(usage + '\n');
    return;
  }
  const { values, positionals: [first, second, third] } = parse(name, args);
  const config = name === 'login' ? validateConfig(values.url, values.key) : null;
  const session = await openSession();
  try {
    const { call } = bridge(session);
    const paging = values.limit == null ? {} : { limit: decimal(values.limit) };
    let result;
    switch (name) {
      case 'login': {
        const { email, password } = await promptCredentials();
        result = await session.login(config, email, password);
        break;
      }
      case 'logout': result = await session.logout(); break;
      case 'whoami': {
        const { id, role } = await session.get();
        result = { id, role };
        break;
      }
      case 'builds': result = await call('list_builds', {
        ...paging, ...(values.after != null && { after_id: decimal(values.after) }),
      }); break;
      case 'build': result = await call('get_build', {
        id: decimal(first), ...paging, ...(values.after != null && { after_item_id: decimal(values.after) }),
      }); break;
      case 'search': result = await call('search', { query: first }); break;
      case 'doc': result = await call('get_document', {
        id: decimal(first), ...(second != null && { rev_no: decimal(second) }),
      }); break;
      case 'diff': result = await call('get_revision_diff', {
        id: decimal(first), from_rev_no: decimal(second), to_rev_no: decimal(third),
      }); break;
      case 'create': result = await call('create_draft_document', await readInput(values.input)); break;
      case 'save': result = await call('save_draft', await readInput(values.input)); break;
    }
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } finally {
    session.close();
  }
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(JSON.stringify(publicError(error)) + '\n');
  process.exitCode = 1;
});
