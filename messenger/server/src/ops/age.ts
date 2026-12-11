// age v1 형식 (https://age-encryption.org/v1) — 설계 12.5 백업 암호화.
// node:crypto만 쓴다(X25519, HKDF-SHA256, ChaCha20-Poly1305, scrypt, HMAC). 표준 형식이라 공식 age 명령으로도 열린다.
//   수신자: X25519(age1…) — 매일 백업. 공개 키만 서버 PC 설정에 있다.
//   암호: scrypt — recovery-key.age(개인 키를 오너 암호로 잠근 파일).
// 본문은 64KiB 조각 STREAM으로 처리해 큰 DB도 메모리에 다 올리지 않는다.
import {
  createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync,
  hkdfSync, randomBytes, scryptSync, timingSafeEqual, type KeyObject,
} from 'node:crypto';
import { closeSync, fsyncSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs';

const VERSION_LINE = 'age-encryption.org/v1';
const CHUNK = 64 * 1024;
const TAG = 16;

export class AgeError extends Error {
  constructor(message: string, readonly code: 'bad_passphrase' | 'no_identity' | 'malformed' | 'auth') {
    super(message);
  }
}

// ── bech32 (BIP 173, 길이 제한 없음 — age 방식) ──
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!;
  }
  return chk >>> 0;
}
const hrpExpand = (hrp: string) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
function convertBits(data: Uint8Array | number[], from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv)) throw new AgeError('bech32 패딩이 올바르지 않습니다.', 'malformed');
  return out;
}
export function bech32Encode(hrp: string, data: Uint8Array): string {
  const words = convertBits(data, 8, 5, true);
  const chk = polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const sum = Array.from({ length: 6 }, (_, i) => (chk >>> (5 * (5 - i))) & 31);
  return hrp + '1' + [...words, ...sum].map((w) => CHARSET[w]).join('');
}
export function bech32Decode(s: string): { hrp: string; data: Buffer } {
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) throw new AgeError('bech32 대소문자가 섞였습니다.', 'malformed');
  const str = s.toLowerCase();
  const pos = str.lastIndexOf('1');
  if (pos < 1 || pos + 7 > str.length) throw new AgeError('bech32 형식이 아닙니다.', 'malformed');
  const hrp = str.slice(0, pos);
  const words = [...str.slice(pos + 1)].map((c) => {
    const i = CHARSET.indexOf(c);
    if (i < 0) throw new AgeError('bech32 글자가 올바르지 않습니다.', 'malformed');
    return i;
  });
  if (polymod([...hrpExpand(hrp), ...words]) !== 1) throw new AgeError('bech32 검사합이 맞지 않습니다.', 'malformed');
  return { hrp, data: Buffer.from(convertBits(words.slice(0, -6), 5, 8, false)) };
}

// ── X25519 키 ──
const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const pubKeyObject = (raw: Buffer) => createPublicKey({ key: Buffer.concat([X25519_SPKI, raw]), format: 'der', type: 'spki' });
const privKeyObject = (raw: Buffer) => createPrivateKey({ key: Buffer.concat([X25519_PKCS8, raw]), format: 'der', type: 'pkcs8' });
const rawPub = (k: KeyObject) => Buffer.from((k.export({ format: 'jwk' }) as { x: string }).x, 'base64url');
const rawPriv = (k: KeyObject) => Buffer.from((k.export({ format: 'jwk' }) as { d: string }).d, 'base64url');

export interface Identity {
  /** AGE-SECRET-KEY-1… */
  secret: string;
  /** age1… */
  recipient: string;
}

export function generateIdentity(): Identity {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  return {
    secret: bech32Encode('age-secret-key-', rawPriv(privateKey)).toUpperCase(),
    recipient: bech32Encode('age', rawPub(publicKey)),
  };
}

export function parseRecipient(s: string): Buffer {
  const { hrp, data } = bech32Decode(s.trim());
  if (hrp !== 'age' || data.length !== 32) throw new AgeError('age 공개 키(age1…)가 아닙니다.', 'malformed');
  return data;
}

export function parseIdentity(s: string): { priv: Buffer; recipient: string } {
  const { hrp, data } = bech32Decode(s.trim());
  if (hrp !== 'age-secret-key-' || data.length !== 32) throw new AgeError('age 개인 키(AGE-SECRET-KEY-1…)가 아닙니다.', 'malformed');
  return { priv: data, recipient: bech32Encode('age', rawPub(createPublicKey(privKeyObject(data)))) };
}

/** age 키 파일(주석 줄 + AGE-SECRET-KEY-1… 줄)에서 첫 개인 키를 읽는다 */
export function identityFromKeyFile(text: string): { priv: Buffer; recipient: string } {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('AGE-SECRET-KEY-1'));
  if (!line) throw new AgeError('키 파일에 개인 키가 없습니다.', 'malformed');
  return parseIdentity(line);
}

export function keyFileText(id: Identity, createdAt = new Date()): string {
  return `# created: ${createdAt.toISOString()}\n# public key: ${id.recipient}\n${id.secret}\n`;
}

// ── 머리 ──
const b64 = (b: Buffer) => b.toString('base64').replace(/=+$/, '');
function unb64(s: string): Buffer {
  if (!/^[A-Za-z0-9+/]*$/.test(s)) throw new AgeError('base64가 올바르지 않습니다.', 'malformed');
  const b = Buffer.from(s, 'base64');
  if (b64(b) !== s) throw new AgeError('base64가 정규형이 아닙니다.', 'malformed');
  return b;
}
const hkdf = (ikm: Buffer, salt: Buffer, info: string) => Buffer.from(hkdfSync('sha256', ikm, salt, info, 32));
const ZERO_NONCE = Buffer.alloc(12);

function aeadSeal(key: Buffer, nonce: Buffer, plain: Buffer): Buffer {
  const c = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG });
  const out = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([out, c.getAuthTag()]);
}
function aeadOpen(key: Buffer, nonce: Buffer, sealed: Buffer): Buffer | null {
  if (sealed.length < TAG) return null;
  const d = createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG });
  d.setAuthTag(sealed.subarray(sealed.length - TAG));
  try {
    return Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG)), d.final()]);
  } catch {
    return null;
  }
}

interface Stanza {
  type: string;
  args: string[];
  body: Buffer;
}

function stanzaText(s: Stanza): string {
  const body = b64(s.body);
  const lines: string[] = [];
  for (let i = 0; i < body.length; i += 64) lines.push(body.slice(i, i + 64));
  if (body.length % 64 === 0) lines.push(''); // 마지막 줄은 64자보다 짧아야 한다
  return `-> ${[s.type, ...s.args].join(' ')}\n${lines.join('\n')}\n`;
}

export type Recipient = { kind: 'x25519'; publicKey: Buffer } | { kind: 'scrypt'; passphrase: string; logN?: number };

function wrap(fileKey: Buffer, r: Recipient): Stanza {
  if (r.kind === 'x25519') {
    const eph = generateKeyPairSync('x25519');
    const share = rawPub(eph.publicKey);
    const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: pubKeyObject(r.publicKey) });
    const key = hkdf(shared, Buffer.concat([share, r.publicKey]), 'age-encryption.org/v1/X25519');
    return { type: 'X25519', args: [b64(share)], body: aeadSeal(key, ZERO_NONCE, fileKey) };
  }
  const logN = r.logN ?? 18;
  const salt = randomBytes(16);
  const key = scryptKey(r.passphrase, salt, logN);
  return { type: 'scrypt', args: [b64(salt), String(logN)], body: aeadSeal(key, ZERO_NONCE, fileKey) };
}

function scryptKey(passphrase: string, salt: Buffer, logN: number): Buffer {
  const N = 2 ** logN;
  return scryptSync(Buffer.from(passphrase, 'utf8'), Buffer.concat([Buffer.from('age-encryption.org/v1/scrypt'), salt]), 32, {
    N, r: 8, p: 1, maxmem: 256 * N * 8 + 1024 * 1024,
  });
}

export type Unwrapper = { kind: 'x25519'; priv: Buffer } | { kind: 'scrypt'; passphrase: string; maxLogN?: number };

function unwrap(stanzas: Stanza[], u: Unwrapper): Buffer {
  if (stanzas.some((s) => s.type === 'scrypt') && stanzas.length !== 1) throw new AgeError('scrypt 묶음은 하나만 있어야 합니다.', 'malformed');
  for (const s of stanzas) {
    if (u.kind === 'x25519' && s.type === 'X25519') {
      if (s.args.length !== 1) throw new AgeError('X25519 묶음이 올바르지 않습니다.', 'malformed');
      const share = unb64(s.args[0]!);
      if (share.length !== 32 || s.body.length !== 32) throw new AgeError('X25519 묶음 길이가 올바르지 않습니다.', 'malformed');
      const priv = privKeyObject(u.priv);
      const shared = diffieHellman({ privateKey: priv, publicKey: pubKeyObject(share) });
      if (shared.every((b) => b === 0)) throw new AgeError('X25519 공유 값이 0입니다.', 'malformed');
      const key = hkdf(shared, Buffer.concat([share, rawPub(createPublicKey(priv))]), 'age-encryption.org/v1/X25519');
      const fk = aeadOpen(key, ZERO_NONCE, s.body);
      if (fk) return fk;
    } else if (u.kind === 'scrypt' && s.type === 'scrypt') {
      if (s.args.length !== 2 || !/^[1-9][0-9]?$/.test(s.args[1]!)) throw new AgeError('scrypt 묶음이 올바르지 않습니다.', 'malformed');
      const salt = unb64(s.args[0]!);
      const logN = Number(s.args[1]);
      if (salt.length !== 16 || s.body.length !== 32) throw new AgeError('scrypt 묶음 길이가 올바르지 않습니다.', 'malformed');
      if (logN > (u.maxLogN ?? 22)) throw new AgeError('scrypt 작업량이 너무 큽니다.', 'malformed');
      const fk = aeadOpen(scryptKey(u.passphrase, salt, logN), ZERO_NONCE, s.body);
      if (fk) return fk;
      throw new AgeError('암호가 맞지 않습니다.', 'bad_passphrase');
    }
  }
  throw new AgeError(u.kind === 'scrypt' ? '암호로 잠근 파일이 아닙니다.' : '이 키로 열 수 있는 파일이 아닙니다.', 'no_identity');
}

function headerFor(fileKey: Buffer, recipients: Recipient[]): Buffer {
  if (!recipients.length) throw new AgeError('수신자가 없습니다.', 'malformed');
  if (recipients.some((r) => r.kind === 'scrypt') && recipients.length > 1) throw new AgeError('scrypt는 단독으로만 씁니다.', 'malformed');
  const body = `${VERSION_LINE}\n${recipients.map((r) => stanzaText(wrap(fileKey, r))).join('')}---`;
  const mac = createHmac('sha256', hkdf(fileKey, Buffer.alloc(0), 'header')).update(body).digest();
  return Buffer.from(`${body} ${b64(mac)}\n`, 'latin1');
}

/** 머리를 읽는다. 돌려주는 offset은 본문 시작 위치 */
function parseHeader(buf: Buffer): { stanzas: Stanza[]; macInput: string; mac: Buffer; offset: number } {
  const end = buf.indexOf('\n---');
  if (end < 0) throw new AgeError('age 머리를 찾을 수 없습니다.', 'malformed');
  const nl = buf.indexOf('\n', end + 4);
  if (nl < 0) throw new AgeError('age 머리가 끝나지 않았습니다.', 'malformed');
  const text = buf.subarray(0, nl).toString('latin1');
  const lines = text.split('\n');
  if (lines[0] !== VERSION_LINE) throw new AgeError('age v1 파일이 아닙니다.', 'malformed');
  const stanzas: Stanza[] = [];
  let i = 1;
  while (i < lines.length - 1) {
    const l = lines[i]!;
    if (!l.startsWith('-> ')) throw new AgeError('age 묶음 줄이 올바르지 않습니다.', 'malformed');
    const [type, ...args] = l.slice(3).split(' ');
    if (!type) throw new AgeError('age 묶음 종류가 없습니다.', 'malformed');
    i++;
    let body = '';
    for (;;) {
      const bl = lines[i];
      if (bl === undefined || i >= lines.length - 1) throw new AgeError('age 묶음 본문이 끝나지 않았습니다.', 'malformed');
      if (bl.length > 64) throw new AgeError('age 묶음 본문 줄이 깁니다.', 'malformed');
      body += bl;
      i++;
      if (bl.length < 64) break;
    }
    stanzas.push({ type, args, body: unb64(body) });
  }
  const last = lines[lines.length - 1]!;
  if (!last.startsWith('--- ')) throw new AgeError('age 머리 끝 줄이 올바르지 않습니다.', 'malformed');
  return { stanzas, macInput: text.slice(0, text.length - last.length + 3), mac: unb64(last.slice(4)), offset: nl + 1 };
}

function streamNonce(counter: number, last: boolean): Buffer {
  const n = Buffer.alloc(12);
  n.writeUIntBE(counter, 5, 6); // 11바이트 큰 끝 계수기의 아래 6바이트(2^48 조각이면 충분)
  n[11] = last ? 1 : 0;
  return n;
}

// ── 바이트 단위 ──
export function encrypt(plain: Buffer, recipients: Recipient[]): Buffer {
  const fileKey = randomBytes(16);
  const nonce = randomBytes(16);
  const key = hkdf(fileKey, nonce, 'payload');
  const parts: Buffer[] = [headerFor(fileKey, recipients), nonce];
  const n = Math.max(1, Math.ceil(plain.length / CHUNK));
  for (let i = 0; i < n; i++) parts.push(aeadSeal(key, streamNonce(i, i === n - 1), plain.subarray(i * CHUNK, (i + 1) * CHUNK)));
  return Buffer.concat(parts);
}

export function decrypt(data: Buffer, u: Unwrapper): Buffer {
  const h = parseHeader(data);
  const fileKey = unwrap(h.stanzas, u);
  checkMac(fileKey, h.macInput, h.mac);
  const nonce = data.subarray(h.offset, h.offset + 16);
  if (nonce.length !== 16) throw new AgeError('age 본문이 잘렸습니다.', 'malformed');
  const key = hkdf(fileKey, nonce, 'payload');
  const body = data.subarray(h.offset + 16);
  const out: Buffer[] = [];
  const sealedChunk = CHUNK + TAG;
  const n = Math.max(1, Math.ceil(body.length / sealedChunk));
  for (let i = 0; i < n; i++) {
    const last = i === n - 1;
    const p = aeadOpen(key, streamNonce(i, last), body.subarray(i * sealedChunk, (i + 1) * sealedChunk));
    if (!p) throw new AgeError('age 본문 인증에 실패했습니다.', 'auth');
    if (last && p.length === 0 && i > 0) throw new AgeError('age 마지막 조각이 비었습니다.', 'malformed');
    out.push(p);
  }
  return Buffer.concat(out);
}

function checkMac(fileKey: Buffer, macInput: string, mac: Buffer): void {
  const want = createHmac('sha256', hkdf(fileKey, Buffer.alloc(0), 'header')).update(macInput, 'latin1').digest();
  if (mac.length !== want.length || !timingSafeEqual(mac, want)) throw new AgeError('age 머리 인증에 실패했습니다.', 'auth');
}

// ── 파일 단위(조각씩, 메모리에 다 올리지 않는다). 다 쓴 뒤 이름을 바꾼다 ──
export function encryptFile(src: string, dest: string, recipients: Recipient[]): void {
  const fileKey = randomBytes(16);
  const nonce = randomBytes(16);
  const key = hkdf(fileKey, nonce, 'payload');
  const tmp = `${dest}.partial`;
  const fin = openSync(src, 'r');
  const fout = openSync(tmp, 'w');
  try {
    writeSync(fout, headerFor(fileKey, recipients));
    writeSync(fout, nonce);
    let cur = Buffer.alloc(CHUNK);
    let curLen = readFull(fin, cur);
    let i = 0;
    for (;;) {
      const next = Buffer.alloc(CHUNK);
      const nextLen = curLen === CHUNK ? readFull(fin, next) : 0;
      const last = nextLen === 0;
      writeSync(fout, aeadSeal(key, streamNonce(i, last), cur.subarray(0, curLen)));
      if (last) break;
      cur = next;
      curLen = nextLen;
      i++;
    }
    fsyncSync(fout);
  } catch (e) {
    closeSync(fout);
    closeSync(fin);
    rmSync(tmp, { force: true });
    throw e;
  }
  closeSync(fout);
  closeSync(fin);
  renameSync(tmp, dest);
}

function readFull(fd: number, buf: Buffer): number {
  let off = 0;
  while (off < buf.length) {
    const n = readSync(fd, buf, off, buf.length - off, null);
    if (n === 0) break;
    off += n;
  }
  return off;
}

/** 조각씩 풀어 dest에 쓴다(sink로 해시 등을 함께 계산할 수 있다) */
export function decryptFile(src: string, dest: string, u: Unwrapper, sink?: (chunk: Buffer) => void): number {
  const fin = openSync(src, 'r');
  const tmp = `${dest}.partial`;
  let fout: number | null = null;
  let total = 0;
  try {
    // 머리는 앞 64KiB 안에 있다고 본다(묶음 몇 개뿐이다)
    const headBuf = Buffer.alloc(CHUNK);
    const headLen = readFull(fin, headBuf);
    const h = parseHeader(headBuf.subarray(0, headLen));
    const fileKey = unwrap(h.stanzas, u);
    checkMac(fileKey, h.macInput, h.mac);
    const sealedChunk = CHUNK + TAG;
    let pending = headBuf.subarray(h.offset, headLen);
    const fill = (min: number) => {
      while (pending.length < min) {
        const more = Buffer.alloc(sealedChunk);
        const n = readFull(fin, more);
        if (n === 0) break;
        pending = Buffer.concat([pending, more.subarray(0, n)]);
      }
    };
    fill(16);
    if (pending.length < 16) throw new AgeError('age 본문이 잘렸습니다.', 'malformed');
    const key = hkdf(fileKey, pending.subarray(0, 16), 'payload');
    pending = pending.subarray(16);
    fout = openSync(tmp, 'w');
    for (let i = 0; ; i++) {
      fill(sealedChunk + 1); // 다음 조각이 있는지 알려고 한 바이트 더
      const sealed = pending.subarray(0, sealedChunk);
      const last = pending.length <= sealedChunk;
      const p = aeadOpen(key, streamNonce(i, last), sealed);
      if (!p) throw new AgeError('age 본문 인증에 실패했습니다.', 'auth');
      if (last && p.length === 0 && i > 0) throw new AgeError('age 마지막 조각이 비었습니다.', 'malformed');
      writeSync(fout, p);
      sink?.(p);
      total += p.length;
      pending = pending.subarray(sealed.length);
      if (last) break;
    }
    fsyncSync(fout);
  } catch (e) {
    if (fout !== null) closeSync(fout);
    closeSync(fin);
    rmSync(tmp, { force: true });
    throw e;
  }
  closeSync(fout!);
  closeSync(fin);
  renameSync(tmp, dest);
  return total;
}
