// 공용 fetch: 원본 고정, 리디렉션 거부, 시간 제한, 전송량 집계
import { PtError } from './errors';
import { egress } from './usage';

export interface HttpResult { status: number; text: string; headers: Headers }

export async function http(origin: string, path: string, init: RequestInit & { timeoutMs?: number; write?: boolean } = {}): Promise<HttpResult> {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new PtError('USAGE', '허용되지 않은 주소입니다.');
  const signal = AbortSignal.timeout(init.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal });
  } catch (e) {
    const timeout = (e as Error)?.name === 'TimeoutError';
    throw new PtError('NETWORK', timeout ? '서버 응답이 시간 안에 오지 않았습니다.' : '서버에 연결할 수 없습니다. 네트워크를 확인하세요.', {
      outcome: init.write ? 'unknown' : 'not_applied',
    });
  }
  const text = await res.text();
  egress.add(text.length + 300);
  return { status: res.status, text, headers: res.headers };
}

export function parseJson(text: string): unknown {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}
