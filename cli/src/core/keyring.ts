// 자격 증명 저장 (docs/DESIGN-ai-cli.md 5.3): @napi-rs/keyring(Windows 자격 증명 관리자)
// 서비스 planningtool-cli, 계정 <host>/<user-id>/…, 1,000자 청크, 임시 슬롯 전환.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { isSea } from 'node:sea';
import { PtError } from './errors';
import { isLocalUrl } from './config';

const SERVICE = 'planningtool-cli';
const CHUNK = 1000;
const MAX_CHUNKS = 16;

export interface Vault {
  read(name: string): string | null;
  write(name: string, value: string): void;
  remove(name: string): void;
}

const keyringError = () => new PtError('AUTH', 'Windows 자격 증명 저장소 작업에 실패했습니다.');

// 앱에 들어 있는 단일 실행 파일(pt.exe, Node SEA)은 node_modules가 없으므로
// 같은 폴더의 keyring.node(@napi-rs/keyring 네이티브 바인딩)를 직접 연다.
function loadKeyringModule(): unknown {
  if (isSea()) {
    const m = { exports: {} as unknown };
    process.dlopen(m, join(dirname(process.execPath), 'keyring.node'));
    return m.exports;
  }
  return createRequire(import.meta.url)('@napi-rs/keyring');
}

function napiVault(): Vault {
  let mod: { Entry: new (service: string, account: string) => { getPassword(): string | null; setPassword(v: string): void; deletePassword(): boolean } };
  try {
    mod = loadKeyringModule() as typeof mod;
  } catch {
    throw new PtError('INTERNAL', isSea()
      ? `keyring.node를 불러오지 못했습니다(${join(dirname(process.execPath), 'keyring.node')}). Folio 앱을 다시 설치하세요.`
      : '@napi-rs/keyring을 불러오지 못했습니다. 저장소에서 npm ci를 다시 실행하세요.');
  }
  const entry = (name: string) => new mod.Entry(SERVICE, name);
  return {
    read(name) {
      try { return entry(name).getPassword() ?? null; } catch (e) {
        if (/no.*(entry|matching)|not found/i.test(String((e as Error).message))) return null;
        throw keyringError();
      }
    },
    write(name, value) {
      try { entry(name).setPassword(value); } catch { throw keyringError(); }
    },
    remove(name) {
      try { entry(name).deletePassword(); } catch { /* 없는 항목 */ }
    },
  };
}

export function keyringSelfTest(): { ok: boolean; keyring: boolean; error?: string } {
  try {
    const v = napiVault();
    const name = `selftest/${process.pid}`;
    v.write(name, 'ok');
    const back = v.read(name);
    v.remove(name);
    return back === 'ok' ? { ok: true, keyring: true } : { ok: false, keyring: false, error: '읽은 값이 다릅니다.' };
  } catch (e) {
    return { ok: false, keyring: false, error: (e as Error).message };
  }
}

// 시험 전용 파일 저장소. 로컬 서버(127.0.0.1·localhost)에만 쓴다.
function fileVault(dir: string): Vault {
  mkdirSync(dir, { recursive: true });
  const p = (name: string) => join(dir, createHash('sha256').update(name).digest('hex').slice(0, 32));
  return {
    read(name) { try { return readFileSync(p(name), 'utf8'); } catch { return null; } },
    write(name, value) { writeFileSync(p(name), value); },
    remove(name) { rmSync(p(name), { force: true }); },
  };
}

export function openVault(serverUrl: string): Vault {
  const testDir = process.env.PT_TEST_KEYRING_DIR;
  if (testDir) {
    if (!isLocalUrl(serverUrl)) throw new PtError('USAGE', 'PT_TEST_KEYRING_DIR는 로컬 시험 서버에서만 쓸 수 있습니다.');
    return fileVault(testDir);
  }
  return napiVault();
}

// 비활성 슬롯(a/b)에 청크를 다 쓴 뒤 active 포인터를 바꾼다. 쓰는 중 끊겨도 이전 슬롯이 남는다.
export function tokenStore(vault: Vault, ns: string) {
  function readSlot(pointer: string): { slot: string; value: string } | null {
    const manifest = vault.read(`${ns}/${pointer}`);
    const m = manifest && /^([ab]):([1-9]\d?)$/.exec(manifest);
    if (!m || Number(m[2]) > MAX_CHUNKS) return null;
    const chunks: string[] = [];
    for (let i = 0; i < Number(m[2]); i++) {
      const c = vault.read(`${ns}/${m[1]}/${i}`);
      if (typeof c !== 'string' || c.length < 1 || c.length > CHUNK) return null;
      chunks.push(c);
    }
    return { slot: m[1], value: chunks.join('') };
  }
  function clearSlot(slot: string, from = 0) {
    for (let i = from; i < MAX_CHUNKS; i++) vault.remove(`${ns}/${slot}/${i}`);
  }
  return {
    read(): string | null {
      return readSlot('active')?.value ?? null;
    },
    write(value: string) {
      const count = Math.ceil(value.length / CHUNK);
      if (count < 1 || count > MAX_CHUNKS) throw keyringError();
      const current = readSlot('active');
      const slot = current?.slot === 'a' ? 'b' : 'a';
      for (let i = 0; i < count; i++) vault.write(`${ns}/${slot}/${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
      clearSlot(slot, count);
      vault.write(`${ns}/active`, `${slot}:${count}`);  // 포인터 한 번 쓰기로 전환
      clearSlot(slot === 'a' ? 'b' : 'a');
    },
    clear() {
      vault.remove(`${ns}/active`);
      clearSlot('a');
      clearSlot('b');
    },
  };
}
