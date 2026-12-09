// 요청 ID·입력 해시·커서 (docs/DESIGN-ai-cli.md 4.5·4.7)
import { createHash, randomUUID } from 'node:crypto';
import { usage } from './errors';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 키 순서를 고정한 JSON (해시용)
export function canonical(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

export function sha256(s: string | Uint8Array): string {
  return createHash('sha256').update(s).digest('hex');
}

export function inputHash(fn: string, args: unknown): string {
  return sha256(`${fn}\n${canonical(args)}`);
}

// RFC 4122 UUID v5 (SHA-1, 이름 공간 = 다른 UUID)
export function uuidV5(namespace: string, name: string): string {
  if (!UUID_RE.test(namespace)) throw usage('요청 ID는 UUID여야 합니다.');
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

// 명령 하나의 쓰기 순번별 요청 ID. 0번은 주어진 ID 그대로, 그 뒤는 v5 파생.
export class RequestIds {
  private n = 0;
  readonly base: string;
  readonly given: boolean;
  constructor(base?: string) {
    if (base !== undefined && !UUID_RE.test(base)) throw usage('--request-id는 UUID여야 합니다.');
    this.given = base !== undefined;
    this.base = (base ?? randomUUID()).toLowerCase();
  }
  next(): string {
    const id = this.peek();
    this.n++;
    return id;
  }
  // 다음 쓰기가 쓸 요청 ID(문서 저장은 본문 p.request_id에도 같은 값을 넣는다)
  peek(): string {
    return this.n === 0 ? this.base : uuidV5(this.base, `#${this.n}`);
  }
  get used(): number { return this.n; }
}

export interface CursorBody { v: 1; cmd: string; filter_hash: string; server: string; after: unknown }

export function encodeCursor(cmd: string, filter: unknown, server: string, after: unknown): string {
  const body: CursorBody = { v: 1, cmd, filter_hash: sha256(canonical(filter)).slice(0, 16), server, after };
  return Buffer.from(JSON.stringify(body)).toString('base64url');
}

export function decodeCursor(cursor: string, cmd: string, filter: unknown, server: string): unknown {
  let body: CursorBody;
  try { body = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw usage('커서 형식이 올바르지 않습니다.'); }
  if (body?.v !== 1 || body.cmd !== cmd || body.server !== server || body.filter_hash !== sha256(canonical(filter)).slice(0, 16)) {
    throw usage('이 커서는 다른 명령·필터·서버에서 만든 것입니다. 같은 조건으로 다시 조회하세요.');
  }
  return body.after;
}
