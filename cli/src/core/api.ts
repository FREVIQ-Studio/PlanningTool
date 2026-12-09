// PostgREST·Storage·Edge 호출. publishable 키 + 사용자 JWT만 쓴다 (docs/DESIGN-ai-cli.md 3·5.1)
import { CLI_VERSION } from './envelope';
import { PtError, fromServer } from './errors';
import { http, parseJson, type HttpResult } from './http';

export interface ApiOptions {
  url: string;
  key: string;
  token: (force?: boolean) => Promise<string>;
  via: 'cli' | 'mcp';
  agent?: string | null;
}

export interface WriteOpts { requestId: string; inputHash: string }

const RETRYABLE = new Set([502, 503, 504]);

export function clientHeader(via: string, agent?: string | null): string {
  const a = agent ? `; agent=${agent.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40)}` : '';
  return `planningtool-cli/${CLI_VERSION}; via=${via}${a}`;
}

export class Api {
  constructor(readonly o: ApiOptions) {}

  get server(): string { return new URL(this.o.url).host; }

  private async headers(extra: Record<string, string> = {}, force = false): Promise<Record<string, string>> {
    return {
      apikey: this.o.key,
      authorization: `Bearer ${await this.o.token(force)}`,
      'x-pt-client': clientHeader(this.o.via, this.o.agent),
      ...extra,
    };
  }

  // 401(JWT 만료)이면 한 번 갱신 후 재시도. 쓰기는 영수증이 있으므로 네트워크·502~504에서 같은 요청 ID로 한 번 재시도.
  private async send(path: string, init: { method: string; body?: BodyInit; headers?: Record<string, string>; write?: boolean; timeoutMs?: number }): Promise<HttpResult> {
    let force = false;
    for (let attempt = 0; ; attempt++) {
      let r: HttpResult;
      try {
        r = await http(this.o.url, path, { method: init.method, body: init.body, headers: await this.headers(init.headers, force), write: init.write, timeoutMs: init.timeoutMs });
      } catch (e) {
        if (e instanceof PtError && e.code === 'NETWORK' && attempt === 0 && (init.write ? !!init.headers?.['x-pt-request-id'] : true)) continue;
        throw e;
      }
      if (r.status === 401 && !force) {
        const body = parseJson(r.text) as { code?: string } | null;
        if (!body?.code || body.code === 'PGRST301' || body.code === 'PGRST302') { force = true; continue; }
      }
      if (RETRYABLE.has(r.status) && attempt === 0 && (!init.write || !!init.headers?.['x-pt-request-id'])) continue;
      return r;
    }
  }

  private fail(r: HttpResult, write: boolean): never {
    const body = parseJson(r.text);
    const err = fromServer(typeof body === 'object' ? body as never : { message: String(body ?? '') }, r.status);
    if (write && RETRYABLE.has(r.status)) err.outcome = 'unknown';
    throw err;
  }

  async rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}, write?: WriteOpts): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json', prefer: 'return=representation' };
    if (write) {
      headers['x-pt-request-id'] = write.requestId;
      headers['x-pt-input-hash'] = write.inputHash;
    }
    const r = await this.send(`/rest/v1/rpc/${encodeURIComponent(fn)}`, { method: 'POST', body: JSON.stringify(args), headers, write: !!write });
    if (r.status >= 300) this.fail(r, !!write);
    return parseJson(r.text) as T;
  }

  // 읽기 RPC는 GET이 아니라 POST로(긴 인자), 쓰기 헤더 없이
  async read<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.rpc<T>(fn, args);
  }

  // 뷰·표 SELECT. query는 PostgREST 쿼리 문자열 조각 목록
  async select<T = Record<string, unknown>>(rel: string, query: Record<string, string | undefined>): Promise<T[]> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.append(k, v);
    const r = await this.send(`/rest/v1/${encodeURIComponent(rel)}?${qs}`, { method: 'GET', headers: { accept: 'application/json' } });
    if (r.status >= 300) this.fail(r, false);
    return parseJson(r.text) as T[];
  }

  async one<T = Record<string, unknown>>(rel: string, query: Record<string, string | undefined>, what: string): Promise<T> {
    const rows = await this.select<T>(rel, { ...query, limit: '1' });
    if (!rows.length) throw new PtError('NOT_FOUND', `${what}을(를) 찾을 수 없거나 볼 권한이 없습니다.`);
    return rows[0];
  }

  async upload(path: string, bytes: Uint8Array, mime: string): Promise<'created' | 'exists'> {
    const r = await this.send(`/storage/v1/object/attachments/${path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'POST', body: bytes as unknown as BodyInit, headers: { 'content-type': mime, 'x-upsert': 'false', 'cache-control': '3600' }, write: true, timeoutMs: 120_000,
    });
    if (r.status === 200 || r.status === 201) return 'created';
    const body = parseJson(r.text) as Record<string, unknown> | null;
    if (r.status === 409 || body?.error === 'Duplicate' || String(body?.statusCode) === '409') return 'exists';
    if (r.status === 403 || String(body?.statusCode) === '403') {
      throw new PtError('FORBIDDEN', '첨부를 올릴 권한이 없습니다. AI 계정이면 attachment 능력·업로드 예산(24시간 50MB, 미등록 20개)을 확인하세요.', { reason: 'storage_policy' });
    }
    if (r.status === 413) throw new PtError('INVALID', '파일이 너무 큽니다.');
    throw new PtError('INTERNAL', `첨부 업로드 실패(${r.status})`, { outcome: r.status >= 500 ? 'unknown' : 'not_applied' });
  }

  async download(path: string): Promise<Uint8Array> {
    const url = `/storage/v1/object/authenticated/attachments/${path.split('/').map(encodeURIComponent).join('/')}`;
    let force = false;
    for (;;) {
      const res = await fetch(new URL(url, this.o.url), { headers: await this.headers({}, force), redirect: 'error', signal: AbortSignal.timeout(120_000) })
        .catch(() => { throw new PtError('NETWORK', '서버에 연결할 수 없습니다.'); });
      if (res.status === 401 && !force) { force = true; continue; }
      if (res.status === 404 || res.status === 400) throw new PtError('NOT_FOUND', '첨부 파일을 찾을 수 없습니다.');
      if (!res.ok) throw new PtError('INTERNAL', `첨부 내려받기 실패(${res.status})`);
      const buf = new Uint8Array(await res.arrayBuffer());
      (await import('./usage')).egress.add(buf.length);
      return buf;
    }
  }

  async removeObjects(paths: string[]): Promise<void> {
    const r = await this.send('/storage/v1/object/attachments', { method: 'DELETE', body: JSON.stringify({ prefixes: paths }), headers: { 'content-type': 'application/json' }, write: true });
    if (r.status >= 300) throw new PtError('INTERNAL', `저장소 객체 삭제 실패(${r.status})`, { outcome: 'unknown' });
  }

  // Edge Function: 자동 재시도 금지(멱등 아님)
  async edge<T = unknown>(name: string, body: unknown): Promise<T> {
    const r = await http(this.o.url, `/functions/v1/${encodeURIComponent(name)}`, {
      method: 'POST', body: JSON.stringify(body), headers: { ...(await this.headers({ 'content-type': 'application/json' })) }, write: true, timeoutMs: 30_000,
    }).catch((e) => { if (e instanceof PtError) e.outcome = 'unknown'; throw e; });
    const parsed = parseJson(r.text) as Record<string, unknown> | null;
    if (r.status >= 300) {
      const err = fromServer({ code: typeof parsed?.code === 'string' ? parsed.code : undefined, message: typeof parsed?.message === 'string' ? parsed.message : `기능 호출 실패(${r.status})`, details: parsed?.details }, r.status);
      err.outcome = r.status >= 500 ? 'unknown' : 'not_applied';
      throw err;
    }
    return parsed as T;
  }
}
