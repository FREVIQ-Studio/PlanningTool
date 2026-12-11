// 업데이트 서명 검증 (설계 12.8): 앱 업데이트와 같은 minisign 키. 공개 키는 실행 파일 안에 있다.
// minisign 형식: 공개 키 = base64("Ed" + 키 번호 8바이트 + Ed25519 공개 키 32바이트)
//               서명 파일 = "untrusted comment: …" / base64(알고리즘 2 + 키 번호 8 + 서명 64) / "trusted comment: …" / base64(전역 서명 64)
//   알고리즘 "ED": 서명 대상은 BLAKE2b-512(파일). "Ed"(옛 방식): 파일 그대로.
//   전역 서명 = Ed25519(서명 64바이트 ‖ trusted comment 본문). 둘 다 맞아야 한다.
// Tauri 서명기처럼 서명 파일 전체를 base64로 한 번 더 감싼 것도 받는다.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** src-tauri/tauri.conf.json plugins.updater.pubkey와 같은 키 (minisign public key 225B6E7CA2C256C7) */
export const RELEASE_PUBLIC_KEY = 'RWTHVsKifG5bIida/hbEQaemwteDclXbaKp6h6GNdU8R8PN4BQcx8msp';

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

export class ReleaseError extends Error {}

function parsePublicKey(b64: string): { keyId: Buffer; key: Buffer } {
  const raw = Buffer.from(b64.trim(), 'base64');
  if (raw.length !== 42 || raw.subarray(0, 2).toString('latin1') !== 'Ed') throw new ReleaseError('minisign 공개 키 형식이 아닙니다.');
  return { keyId: raw.subarray(2, 10), key: raw.subarray(10) };
}

function sigLines(text: string): string[] {
  let t = text.replace(/^﻿/, '').trim();
  if (!t.startsWith('untrusted comment:')) {
    const decoded = Buffer.from(t, 'base64').toString('utf8');
    if (decoded.startsWith('untrusted comment:')) t = decoded.trim();
  }
  return t.split(/\r?\n/);
}

export function verifyMinisign(data: Buffer, sigText: string, publicKeyB64 = RELEASE_PUBLIC_KEY): { trusted_comment: string; prehashed: boolean } {
  const pk = parsePublicKey(publicKeyB64);
  const lines = sigLines(sigText);
  if (lines.length < 4 || !lines[0]!.startsWith('untrusted comment:') || !lines[2]!.startsWith('trusted comment: ')) {
    throw new ReleaseError('minisign 서명 파일 형식이 아닙니다.');
  }
  const sig = Buffer.from(lines[1]!.trim(), 'base64');
  if (sig.length !== 74) throw new ReleaseError('서명 길이가 올바르지 않습니다.');
  const alg = sig.subarray(0, 2).toString('latin1');
  if (alg !== 'ED' && alg !== 'Ed') throw new ReleaseError('모르는 서명 알고리즘입니다.');
  if (!sig.subarray(2, 10).equals(pk.keyId)) throw new ReleaseError('서명한 키가 이 서버가 믿는 키가 아닙니다.');
  const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, pk.key]), format: 'der', type: 'spki' });
  const message = alg === 'ED' ? createHash('blake2b512').update(data).digest() : data;
  const sig64 = sig.subarray(10);
  if (!verify(null, message, key, sig64)) throw new ReleaseError('서명이 맞지 않습니다. 파일이 바뀌었거나 다른 키로 서명했습니다.');
  const trusted = lines[2]!.slice('trusted comment: '.length);
  const global = Buffer.from(lines[3]!.trim(), 'base64');
  if (global.length !== 64 || !verify(null, Buffer.concat([sig64, Buffer.from(trusted, 'utf8')]), key, global)) {
    throw new ReleaseError('서명의 신뢰 주석이 맞지 않습니다.');
  }
  return { trusted_comment: trusted, prehashed: alg === 'ED' };
}

export function verifyReleaseFile(zipPath: string, sigPath: string, publicKeyB64 = RELEASE_PUBLIC_KEY) {
  return verifyMinisign(readFileSync(zipPath), readFileSync(sigPath, 'utf8'), publicKeyB64);
}
