// 티켓·명부 서명 검증 (설계 5.3, protocol/src/auth.ts SignedBlob).
// sign_input = `${context}.${kid}.${payload}`, Ed25519. 공개 키는 kid로 두 개까지.
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import {
  DirectoryClaims, SIGN_CONTEXT, SignedBlob, TicketClaims, signInput,
  type DirectoryClaims as DirectoryClaimsT, type TicketClaims as TicketClaimsT,
} from '@folio/messenger-protocol';
import { E } from '../util/errors';

// SPKI DER 머리(Ed25519): 30 2a 30 05 06 03 2b 65 70 03 21 00
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function parsePublicKey(key: string): KeyObject {
  const k = key.trim();
  if (k.startsWith('-----BEGIN')) {
    const ko = createPublicKey(k);
    if (ko.asymmetricKeyType !== 'ed25519') throw new Error('Ed25519 공개 키가 아닙니다.');
    return ko;
  }
  let raw = Buffer.from(k.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  // SPKI DER(base64, "MCowBQYDK2VwAyEA…")도 받는다: 설치 계약(messenger/installer/README.md)의 defaults.json 예와 openssl 기본 출력
  if (raw.length === 44 && raw.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) raw = raw.subarray(12);
  if (raw.length !== 32) throw new Error('Ed25519 공개 키는 raw 32바이트 또는 SPKI(DER·PEM)여야 합니다.');
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

export class KeyRing {
  private readonly keys = new Map<string, KeyObject>();
  constructor(list: { kid: string; key: string }[]) {
    for (const k of list) this.keys.set(k.kid, parsePublicKey(k.key));
  }

  /** 서명과 형식을 확인하고 payload JSON을 돌려준다 */
  open(blob: unknown, context: string): unknown {
    const b = SignedBlob.safeParse(blob);
    const invalid = context === SIGN_CONTEXT.ticket ? 'ticket_invalid' : 'directory_invalid';
    if (!b.success) throw E.unauth(invalid, '서명된 자료의 형식이 올바르지 않습니다.', true);
    const key = this.keys.get(b.data.kid);
    if (!key) throw E.unauth('unknown_key', '알 수 없는 서명 키입니다.', true);
    const sig = Buffer.from(b.data.sig, 'base64url');
    const ok = sig.length === 64 && verify(null, Buffer.from(signInput(context, b.data.kid, b.data.payload), 'utf8'), key, sig);
    if (!ok) throw E.unauth(invalid, '서명이 맞지 않습니다.', true);
    try {
      return JSON.parse(Buffer.from(b.data.payload, 'base64url').toString('utf8'));
    } catch {
      throw E.unauth(invalid, '서명된 자료를 읽을 수 없습니다.', true);
    }
  }

  ticket(blob: unknown, aud: string, nowMs: number, skewS = 60): TicketClaimsT {
    const c = TicketClaims.safeParse(this.open(blob, SIGN_CONTEXT.ticket));
    if (!c.success) throw E.unauth('ticket_invalid', '티켓 내용이 올바르지 않습니다.', true);
    if (c.data.aud !== aud) throw E.unauth('aud_mismatch', '이 서버용 티켓이 아닙니다.', true);
    const now = Math.floor(nowMs / 1000);
    if (c.data.exp <= c.data.iat || c.data.exp - c.data.iat > 300) throw E.unauth('ticket_invalid', '티켓 기간이 올바르지 않습니다.', true);
    if (now > c.data.exp + skewS || c.data.iat > now + skewS) throw E.unauth('ticket_expired', '티켓이 만료되었습니다.');
    return c.data;
  }

  directory(blob: unknown, aud: string): DirectoryClaimsT {
    const c = DirectoryClaims.safeParse(this.open(blob, SIGN_CONTEXT.directory));
    if (!c.success) throw E.unauth('directory_invalid', '명부 내용이 올바르지 않습니다.', true);
    if (c.data.aud !== aud) throw E.unauth('aud_mismatch', '이 서버용 명부가 아닙니다.', true);
    return c.data;
  }
}
