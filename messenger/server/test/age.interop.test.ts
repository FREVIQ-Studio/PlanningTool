// age 형식 호환 시험: 손으로 만든 src/ops/age.ts가 다른 구현과 서로 풀리는지 본다.
// 외부 도구가 있을 때만 돈다(저장소에 바이너리를 두지 않는다).
//
//   FM_AGE_BIN     공식 age 명령(age.exe). age-keygen.exe가 같은 폴더에 있어야 한다.
//                  https://github.com/FiloSottile/age/releases (v1.2.1에서 확인)
//   FM_TYPAGE_DIR  npm age-encryption(typage, age 작성자의 TypeScript 구현)을 설치한 폴더.
//                  예: mkdir t && cd t && npm init -y && npm i --ignore-scripts age-encryption@0.2.4
//
//   FM_AGE_BIN=…\age.exe FM_TYPAGE_DIR=…\t npx vitest run --config messenger/vitest.config.ts age.interop
//
// 공식 age 명령은 암호를 터미널에서만 읽는다(표준 입력·환경 변수 없음). 그래서 암호(scrypt) 방식은
// typage로 양방향을 확인하고, 공식 명령으로는 X25519 방식을 양방향으로 확인한다.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import * as age from '../src/ops/age';
import { keygen, openRecovery } from '../src/ops/backup';

const AGE = process.env.FM_AGE_BIN;
const TYPAGE = process.env.FM_TYPAGE_DIR;
const dir = mkdtempSync(join(tmpdir(), 'fm-age-interop-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// 조각 경계를 넘는 크기(64KiB 두 개 + 조금)
const DATA = Buffer.alloc(140_000);
for (let i = 0; i < DATA.length; i++) DATA[i] = (i * 131 + 7) & 255;

function run(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} → ${r.status}: ${r.stderr}`);
  return r.stdout;
}

describe.skipIf(!AGE)('official age CLI (X25519)', () => {
  it('age-keygen identity: our encrypt → age -d', () => {
    const keyFile = join(dir, 'official.key');
    run(join(dirname(AGE!), process.platform === 'win32' ? 'age-keygen.exe' : 'age-keygen'), ['-o', keyFile]);
    const recipient = /public key: (age1[0-9a-z]+)/.exec(readFileSync(keyFile, 'utf8'))![1]!;
    const src = join(dir, 'plain1');
    writeFileSync(src, DATA);
    age.encryptFile(src, join(dir, 'ours.age'), [{ kind: 'x25519', publicKey: age.parseRecipient(recipient) }]);
    run(AGE!, ['-d', '-i', keyFile, '-o', join(dir, 'out1'), join(dir, 'ours.age')]);
    expect(readFileSync(join(dir, 'out1')).equals(DATA)).toBe(true);
    // 공식 키 파일을 우리 쪽에서도 읽는다
    expect(age.identityFromKeyFile(readFileSync(keyFile, 'utf8')).recipient).toBe(recipient);
  });

  it('our identity: age -r encrypt → our decrypt, and age -d reads our key file', () => {
    const id = age.generateIdentity();
    const keyFile = join(dir, 'ours.key');
    writeFileSync(keyFile, age.keyFileText(id));
    const src = join(dir, 'plain2');
    writeFileSync(src, DATA);
    run(AGE!, ['-r', id.recipient, '-o', join(dir, 'official.age'), src]);
    const n = age.decryptFile(join(dir, 'official.age'), join(dir, 'out2'), { kind: 'x25519', priv: age.parseIdentity(id.secret).priv });
    expect(n).toBe(DATA.length);
    expect(readFileSync(join(dir, 'out2')).equals(DATA)).toBe(true);
    age.encryptFile(src, join(dir, 'ours2.age'), [{ kind: 'x25519', publicKey: age.parseRecipient(id.recipient) }]);
    run(AGE!, ['-d', '-i', keyFile, '-o', join(dir, 'out3'), join(dir, 'ours2.age')]);
    expect(readFileSync(join(dir, 'out3')).equals(DATA)).toBe(true);
  });

  it('empty and exact-chunk payloads', () => {
    const id = age.generateIdentity();
    const keyFile = join(dir, 'ours3.key');
    writeFileSync(keyFile, age.keyFileText(id));
    for (const n of [0, 65536]) {
      const src = join(dir, `p${n}`);
      writeFileSync(src, DATA.subarray(0, n));
      age.encryptFile(src, join(dir, `p${n}.age`), [{ kind: 'x25519', publicKey: age.parseRecipient(id.recipient) }]);
      run(AGE!, ['-d', '-i', keyFile, '-o', join(dir, `p${n}.out`), join(dir, `p${n}.age`)]);
      expect(readFileSync(join(dir, `p${n}.out`)).length).toBe(n);
      run(AGE!, ['-r', id.recipient, '-o', join(dir, `q${n}.age`), src]);
      expect(age.decrypt(readFileSync(join(dir, `q${n}.age`)), { kind: 'x25519', priv: age.parseIdentity(id.secret).priv }).length).toBe(n);
    }
  });
});

describe.skipIf(!TYPAGE)('typage (age-encryption) — scrypt and X25519', () => {
  const load = async () =>
    (await import(pathToFileURL(join(TYPAGE!, 'node_modules', 'age-encryption', 'dist', 'index.js')).href)) as {
      Encrypter: new () => { setPassphrase(p: string): void; setScryptWorkFactor(n: number): void; addRecipient(r: string): void; encrypt(b: Uint8Array): Promise<Uint8Array> };
      Decrypter: new () => { addPassphrase(p: string): void; addIdentity(i: string): void; decrypt(b: Uint8Array): Promise<Uint8Array> };
      generateIdentity(): Promise<string>;
      identityToRecipient(i: string): Promise<string>;
    };
  const PASS = 'correct horse battery staple';

  it('our recovery-key.age (scrypt, logN 18 like production) opens with typage and yields the same identity', async () => {
    const t = await load();
    const rec = join(dir, 'recovery-key.age');
    const { public_key } = keygen(rec, PASS);
    const d = new t.Decrypter();
    d.addPassphrase(PASS);
    const text = Buffer.from(await d.decrypt(readFileSync(rec))).toString('utf8');
    const secret = text.split('\n').find((l) => l.startsWith('AGE-SECRET-KEY-1'))!;
    expect(await t.identityToRecipient(secret)).toBe(public_key);
  });

  it('typage scrypt file opens with our code (and the recovery flow)', async () => {
    const t = await load();
    const tid = await t.generateIdentity();
    const e = new t.Encrypter();
    e.setPassphrase(PASS);
    e.setScryptWorkFactor(12);
    const sealed = await e.encrypt(Buffer.from(`# created by typage\n${tid}\n`));
    const p = join(dir, 'typage-recovery.age');
    writeFileSync(p, sealed);
    expect(openRecovery(p, PASS).recipient).toBe(await t.identityToRecipient(tid));
    expect(() => openRecovery(p, 'wrong passphrase')).toThrow(/암호/);
  });

  it('X25519 both ways', async () => {
    const t = await load();
    const tid = await t.generateIdentity();
    const ours = age.encrypt(DATA, [{ kind: 'x25519', publicKey: age.parseRecipient(await t.identityToRecipient(tid)) }]);
    const d = new t.Decrypter();
    d.addIdentity(tid);
    expect(Buffer.from(await d.decrypt(ours)).equals(DATA)).toBe(true);
    const id = age.generateIdentity();
    const e = new t.Encrypter();
    e.addRecipient(id.recipient);
    const theirs = Buffer.from(await e.encrypt(DATA));
    expect(age.decrypt(theirs, { kind: 'x25519', priv: age.parseIdentity(id.secret).priv }).equals(DATA)).toBe(true);
  });
});
