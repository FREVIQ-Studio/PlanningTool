// Node 전용 도우미(node:crypto). 서버와 pt가 쓴다. 앱 화면 번들은 index.ts만 가져온다.
import { createHash } from 'node:crypto';
import { inputHashText } from './canonical';

export function sha256Hex(s: string | Uint8Array): string {
  return createHash('sha256').update(s).digest('hex');
}

/** x-pt-input-hash 값 */
export function computeInputHash(op: string, input: { params?: unknown; query?: unknown; body?: unknown }): string {
  return sha256Hex(inputHashText(op, input));
}

/**
 * 업로드 요청 ID → 파일 ID (설계 7.6). 같은 요청 ID로 다시 올리면 같은 파일 ID가 된다.
 * UUID v5(이름 공간 FILE_ID_NAMESPACE, 이름 = 요청 ID 소문자).
 */
export const FILE_ID_NAMESPACE = '6f1c2b8e-3d4a-5e6f-8a9b-0c1d2e3f4a5b';
export function fileIdFromRequestId(requestId: string): string {
  const ns = Buffer.from(FILE_ID_NAMESPACE.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(Buffer.concat([ns, Buffer.from(requestId.toLowerCase(), 'utf8')])).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export * from './index';
