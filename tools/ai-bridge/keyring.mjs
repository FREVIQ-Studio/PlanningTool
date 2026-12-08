import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BridgeError } from './errors.mjs';

const CHUNK_SIZE = 1000;
const MAX_CHUNKS = 16;
const helper = fileURLToPath(new URL('./wincred.ps1', import.meta.url));
const keyringError = () => new BridgeError('KEYRING', 'Windows 자격 증명 저장소 작업에 실패했습니다.');

export function windowsKeyring(lockPath) {
  if (process.platform !== 'win32') throw keyringError();
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File', helper], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const waiting = [];
  let failed = false;
  let lockQueue = Promise.resolve();

  function fail() {
    failed = true;
    for (const { reject } of waiting.splice(0)) reject(keyringError());
    child.kill();
  }

  child.on('error', fail);
  child.on('close', fail);
  child.stdin.on('error', fail);
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const reply = JSON.parse(line);
      if (typeof reply?.ok !== 'boolean') return fail();
      const request = waiting.shift();
      if (!request) return fail();
      if (reply.ok === true) request.resolve(reply.value);
      else request.reject(keyringError());
    } catch {
      fail();
    }
  });

  function send(request) {
    if (failed) throw keyringError();
    return new Promise((resolve, reject) => {
      waiting.push({ resolve, reject });
      child.stdin.write(JSON.stringify(request) + '\n');
    });
  }

  function withLock(action) {
    const result = lockQueue.then(async () => {
      if (!await send({ op: 'lock', path: lockPath })) {
        throw new BridgeError('LOCK_TIMEOUT', 'AI 브리지 잠금을 30초 안에 얻지 못했습니다.');
      }
      try {
        return await action();
      } finally {
        await send({ op: 'unlock' });
      }
    });
    lockQueue = result.catch(() => {});
    return result;
  }

  return {
    read: (name) => send({ op: 'read', name }),
    write: (name, value) => send({ op: 'write', name, value }),
    remove: (name) => send({ op: 'delete', name }),
    withLock,
    close: () => child.stdin.end(),
  };
}

// All token store calls run under the shared lock. Each slot is immutable while active.
export function tokenStore(keyring, namespace) {
  async function readSlot(pointer) {
    const manifest = await keyring.read(`${namespace}/${pointer}`);
    if (manifest === null) return null;
    const match = /^([ab]):([1-9]\d?)$/.exec(manifest);
    if (!match || Number(match[2]) > MAX_CHUNKS) return null;
    const [, slot, count] = match;
    const chunks = await Promise.all(Array.from({ length: Number(count) }, (_, i) =>
      keyring.read(`${namespace}/${slot}/${i}`)));
    if (chunks.some((chunk, i) => typeof chunk !== 'string'
      || chunk.length < 1 || chunk.length > CHUNK_SIZE
      || (i < chunks.length - 1 && chunk.length !== CHUNK_SIZE))) return null;
    return { manifest, slot, token: chunks.join('') };
  }

  function clearSlot(slot, start = 0) {
    return Promise.all(Array.from({ length: MAX_CHUNKS - start }, (_, i) =>
      keyring.remove(`${namespace}/${slot}/${start + i}`)));
  }

  async function promote(staged) {
    await keyring.write(`${namespace}/active`, staged.manifest);
    await clearSlot(staged.slot === 'a' ? 'b' : 'a');
    await keyring.remove(`${namespace}/pending`);
    return staged;
  }

  async function recover() {
    const pending = await keyring.read(`${namespace}/pending`);
    if (pending === null) return readSlot('active');
    const staged = await readSlot('pending');
    if (staged) return promote(staged);
    const active = await readSlot('active');
    if (!active) throw keyringError();
    await keyring.remove(`${namespace}/pending`);
    return active;
  }

  return {
    read: async () => (await recover())?.token ?? null,
    async write(token) {
      const count = Math.ceil(token.length / CHUNK_SIZE);
      if (count < 1 || count > MAX_CHUNKS) throw keyringError();
      const previous = await recover();
      const slot = previous?.slot === 'a' ? 'b' : 'a';
      for (let i = 0; i < count; i++) {
        await keyring.write(`${namespace}/${slot}/${i}`, token.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
      }
      await clearSlot(slot, count);
      const manifest = `${slot}:${count}`;
      await keyring.write(`${namespace}/pending`, manifest);
      await promote({ manifest, slot, token });
    },
    async clear() {
      await keyring.remove(`${namespace}/pending`);
      await keyring.remove(`${namespace}/active`);
      await Promise.all([clearSlot('a'), clearSlot('b')]);
    },
  };
}
