// 최소 WebSocket(RFC 6455) 프레임 처리. 의존성을 SEA 실행 파일에 더하지 않으려고 직접 둔다.
// 지원: 글 프레임, 조각 이어 붙이기, ping/pong/close. 확장(permessage-deflate)과 이진 메시지는 받지 않는다.
// TLS·HTTP 파싱은 Caddy와 node:http가 맡는다. 여기는 업그레이드 뒤 바이트만 다룬다.
import { createHash, randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const acceptKey = (key: string): string => createHash('sha1').update(key + GUID).digest('base64');

export const OP = { CONT: 0x0, TEXT: 0x1, BIN: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa } as const;

export interface FrameSink {
  onText(text: string): void;
  onClose(code: number, reason: string): void;
  /** 프로토콜 위반(닫기 코드와 이유) */
  onError(code: number, reason: string): void;
  onPing?(data: Buffer): void;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * 받은 바이트를 프레임으로 나눈다.
 * @param requireMask 서버는 클라이언트 프레임의 마스크를 요구한다(클라이언트 쪽은 false)
 */
export class FrameParser {
  private buf: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragBytes = 0;
  private fragOp = 0;
  private dead = false;

  constructor(
    private readonly sink: FrameSink,
    private readonly maxMessage: number,
    private readonly requireMask: boolean,
  ) {}

  push(chunk: Buffer): void {
    if (this.dead) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    if (this.buf.length > this.maxMessage + 16 + 1024) return this.fail(1009, 'frame too large');
    while (!this.dead) {
      const f = this.next();
      if (!f) break;
    }
  }

  private fail(code: number, reason: string): void {
    this.dead = true;
    this.buf = Buffer.alloc(0);
    this.sink.onError(code, reason);
  }

  private next(): boolean {
    const b = this.buf;
    if (b.length < 2) return false;
    const fin = (b[0]! & 0x80) !== 0;
    const rsv = b[0]! & 0x70;
    const op = b[0]! & 0x0f;
    const masked = (b[1]! & 0x80) !== 0;
    let len = b[1]! & 0x7f;
    let off = 2;
    if (rsv) return this.fail(1002, 'rsv bits'), false;
    if (masked !== this.requireMask) return this.fail(1002, 'mask'), false;
    if (len === 126) {
      if (b.length < 4) return false;
      len = b.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (b.length < 10) return false;
      const hi = b.readUInt32BE(2);
      if (hi !== 0) return this.fail(1009, 'too large'), false;
      len = b.readUInt32BE(6);
      off = 10;
    }
    if (len > this.maxMessage) return this.fail(1009, 'too large'), false;
    const maskOff = off;
    if (masked) off += 4;
    if (b.length < off + len) return false;
    let payload = b.subarray(off, off + len);
    if (masked) {
      const mask = b.subarray(maskOff, maskOff + 4);
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i]! ^ mask[i & 3]!;
      payload = out;
    } else {
      payload = Buffer.from(payload);
    }
    this.buf = b.subarray(off + len);
    this.frame(fin, op, payload);
    return true;
  }

  private frame(fin: boolean, op: number, payload: Buffer): void {
    if (op >= 0x8) {
      if (!fin || payload.length > 125) return this.fail(1002, 'control frame');
      if (op === OP.CLOSE) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        let reason = '';
        try {
          reason = payload.length > 2 ? utf8.decode(payload.subarray(2)) : '';
        } catch {
          /* 이유는 버린다 */
        }
        this.dead = true;
        this.sink.onClose(code, reason);
        return;
      }
      if (op === OP.PING) this.sink.onPing?.(payload);
      return; // PONG(프로토콜 수준)은 무시한다. 생존 확인은 JSON ping/pong이다
    }
    if (op === OP.BIN) return this.fail(1003, 'binary not supported');
    if (op === OP.TEXT) {
      if (this.fragments.length) return this.fail(1002, 'expected continuation');
      this.fragOp = op;
    } else if (op === OP.CONT) {
      if (!this.fragments.length && !this.fragOp) return this.fail(1002, 'unexpected continuation');
    } else {
      return this.fail(1002, 'unknown opcode');
    }
    this.fragments.push(payload);
    this.fragBytes += payload.length;
    if (this.fragBytes > this.maxMessage) return this.fail(1009, 'too large');
    if (!fin) return;
    const all = this.fragments.length === 1 ? this.fragments[0]! : Buffer.concat(this.fragments);
    this.fragments = [];
    this.fragBytes = 0;
    this.fragOp = 0;
    let text: string;
    try {
      text = utf8.decode(all);
    } catch {
      return this.fail(1007, 'invalid utf-8');
    }
    this.sink.onText(text);
  }
}

export function encodeFrame(op: number, payload: Buffer, mask = false): Buffer {
  const len = payload.length;
  const head = len < 126 ? 2 : len < 65536 ? 4 : 10;
  const out = Buffer.allocUnsafe(head + (mask ? 4 : 0) + len);
  out[0] = 0x80 | op;
  if (len < 126) out[1] = len;
  else if (len < 65536) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeUInt32BE(0, 2);
    out.writeUInt32BE(len, 6);
  }
  if (mask) {
    out[1]! |= 0x80;
    const key = randomBytes(4);
    key.copy(out, head);
    for (let i = 0; i < len; i++) out[head + 4 + i] = payload[i]! ^ key[i & 3]!;
  } else {
    payload.copy(out, head);
  }
  return out;
}

export function closePayload(code: number, reason: string): Buffer {
  const r = Buffer.from(reason.slice(0, 100), 'utf8').subarray(0, 120);
  const b = Buffer.allocUnsafe(2 + r.length);
  b.writeUInt16BE(code, 0);
  r.copy(b, 2);
  return b;
}

/** 업그레이드된 소켓 하나(서버 쪽). 보내기 대기열 크기를 센다(느린 수신 판단) */
export class WsConn {
  private closed = false;
  private pendingWrites = 0;
  private readonly parser: FrameParser;

  constructor(
    readonly socket: Duplex,
    private readonly handlers: { onText(t: string): void; onClose(code: number, reason: string): void },
    maxMessage: number,
  ) {
    this.parser = new FrameParser(
      {
        onText: (t) => this.handlers.onText(t),
        onClose: (code, reason) => {
          this.close(code === 1005 ? 1000 : code, '');
          this.finish(code, reason);
        },
        onError: (code, reason) => {
          this.close(code, reason);
          this.finish(code, reason);
        },
        onPing: (d) => this.raw(OP.PONG, d),
      },
      maxMessage,
      true,
    );
    socket.on('data', (c: Buffer) => this.parser.push(c));
    socket.on('close', () => this.finish(1006, 'socket closed'));
    socket.on('error', () => this.finish(1006, 'socket error'));
  }

  private finished = false;
  private finish(code: number, reason: string): void {
    if (this.finished) return;
    this.finished = true;
    this.closed = true;
    this.handlers.onClose(code, reason);
    setTimeout(() => this.socket.destroy(), 1000).unref();
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  get queued(): number {
    return this.pendingWrites;
  }

  private raw(op: number, payload: Buffer): void {
    if (this.closed || this.socket.destroyed) return;
    this.pendingWrites++;
    this.socket.write(encodeFrame(op, payload), () => {
      this.pendingWrites--;
    });
  }

  sendText(s: string): void {
    this.raw(OP.TEXT, Buffer.from(s, 'utf8'));
  }

  close(code: number, reason: string): void {
    if (this.closed) return;
    this.raw(OP.CLOSE, closePayload(code, reason));
    this.closed = true;
    this.socket.end();
    setTimeout(() => {
      if (!this.socket.destroyed) this.socket.destroy();
    }, 2000).unref();
    this.finish(code, reason);
  }
}
