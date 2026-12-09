// 앱 승인 로그인 (docs/DESIGN-ai-cli.md 5.2)
// 127.0.0.1 임의 포트 1회용 수신기, 32바이트 state + 페어링 코드, POST만, 60초 만료.
import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { PtError } from './errors';

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ';  // I·O 제외

export function pairingCode(): string {
  const letters = Array.from({ length: 4 }, () => ALPHA[randomInt(ALPHA.length)]).join('');
  const digits = String(randomInt(10000)).padStart(4, '0');
  return `${letters}-${digits}`;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function readBody(req: IncomingMessage, max = 8192): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function openUrl(url: string): void {
  if (process.env.PT_NO_OPEN === '1') return;
  // 셸을 거치지 않는다(인자 해석 위험 없음)
  const child = process.platform === 'win32'
    ? spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true })
    : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' });
  child.on('error', () => { /* 앱이 없으면 시간 초과로 안내 */ });
  child.unref();
}

export interface PairingHandle {
  port: number;
  state: string;
  code: string;
  deepLink: string;
  wait: () => Promise<string>;   // token_hash
  close: () => void;
}

export async function startPairing(serverHost: string, timeoutMs = 60_000): Promise<PairingHandle> {
  const state = randomBytes(32).toString('base64url');
  const code = pairingCode();
  let settle!: { resolve: (v: string) => void; reject: (e: unknown) => void };
  const result = new Promise<string>((resolve, reject) => { settle = { resolve, reject }; });
  let done = false;
  const server = createServer(async (req, res) => {
    const reply = (status: number, msg: string) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(msg);
    };
    // 브라우저 교차 출처 요청 차단: Origin 헤더가 있으면 거절(앱의 Rust 요청에는 없다)
    if (req.method !== 'POST' || req.url !== '/cli-login' || req.headers.origin || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return reply(404, 'not found');
    }
    if (done) return reply(410, 'gone');
    try {
      const body = JSON.parse(await readBody(req)) as { state?: unknown; code?: unknown; token_hash?: unknown };
      if (typeof body.state !== 'string' || typeof body.code !== 'string' || typeof body.token_hash !== 'string'
        || !same(body.state, state) || !same(body.code, code) || !/^[A-Za-z0-9_-]{16,200}$/.test(body.token_hash)) {
        return reply(403, 'mismatch');
      }
      done = true;
      reply(200, 'ok');
      settle.resolve(body.token_hash);
    } catch {
      reply(400, 'bad request');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  const timer = setTimeout(() => {
    if (!done) {
      done = true;
      settle.reject(new PtError('AUTH', '60초 안에 앱 승인이 오지 않았습니다. 앱이 실행 중이고 같은 서버에 로그인했는지 확인하세요. 앱이 없으면 --password를 쓰세요.', {
        reason: 'pairing_timeout',
        next: [{ command: 'auth.login', args: { password: true }, cli: 'pt auth login --password' }],
      }));
    }
  }, timeoutMs);
  const close = () => { clearTimeout(timer); server.close(); };
  const q = new URLSearchParams({ port: String(port), state, code, server: serverHost });
  return {
    port, state, code,
    deepLink: `planningtool://cli-login?${q}`,
    wait: () => result.finally(close),
    close,
  };
}
