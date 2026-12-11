// /storage/v1 경로(설계 4.3). storage-js(앱)와 pt CLI가 쓰는 것만:
//   POST   /object/<버킷>/<경로>                 올리기(multipart 또는 바이트 그대로)
//   GET    /object/<버킷>/<경로>, /object/authenticated/<버킷>/<경로>   받기
//   DELETE /object/<버킷>  { prefixes: [...] }   여러 개 지우기
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AuthError, type AuthService } from '../auth/service';
import { BodyTooLarge, bearer, readBody, readJson, sendJson, type Handler } from '../http/server';
import { BUCKET_RE, decodeObjectPath, mimeForName } from './paths';
import { SE, StorageError, type Claims, type Store } from './store';

const MULTIPART_OVERHEAD = 64 * 1024;

function baseMime(v: string | null | undefined): string {
  return (v ?? '').split(';')[0]!.trim().toLowerCase();
}

export function storageRoutes(store: Store, auth: AuthService): Handler {
  const caller = async (req: IncomingMessage): Promise<Claims> => {
    try {
      const { claims, user } = await auth.requireSession(bearer(req));
      return { sub: claims.sub, role: 'authenticated', aud: 'authenticated', session_id: claims.session_id, email: user.email ?? '' };
    } catch (e) {
      if (e instanceof AuthError) throw new StorageError(401, 'Unauthorized', e.message, 'InvalidJWT');
      throw e;
    }
  };

  async function upload(req: IncomingMessage, res: ServerResponse, bucket: string, name: string) {
    const claims = await caller(req);
    const b = await store.bucket(bucket);
    const limit = (b.file_size_limit ?? 50 * 1024 * 1024) + MULTIPART_OVERHEAD;
    const raw = await readBody(req, limit);
    const ct = String(req.headers['content-type'] ?? '');
    let bytes: Buffer;
    let mime: string;
    let cacheControl = String(req.headers['cache-control'] ?? 'max-age=3600');
    if (baseMime(ct) === 'multipart/form-data') {
      const form = await new Response(raw, { headers: { 'content-type': ct } }).formData().catch(() => null);
      if (!form) throw new StorageError(400, 'Invalid Input', 'Malformed multipart body', 'InvalidRequest');
      let file: File | null = null;
      for (const [, v] of form) if (typeof v !== 'string') { file = v; break; }
      if (!file) throw new StorageError(400, 'Invalid Input', 'No file in request', 'InvalidRequest');
      const cc = form.get('cacheControl');
      if (typeof cc === 'string' && /^\d{1,9}$/.test(cc)) cacheControl = `max-age=${cc}`;
      bytes = Buffer.from(await file.arrayBuffer());
      mime = baseMime(file.type) || 'application/octet-stream';
    } else {
      bytes = raw;
      mime = baseMime(ct) || 'application/octet-stream';
    }
    if (/^\d{1,9}$/.test(cacheControl)) cacheControl = `max-age=${cacheControl}`;
    if (!/^(max-age=\d{1,9}|no-cache|no-store)$/.test(cacheControl)) cacheControl = 'max-age=3600';
    // 확장자와 내용 형식이 맞아야 한다
    if (mimeForName(name) !== mime) throw SE.badMime(mime);
    const out = await store.put(claims, bucket, name, bytes, mime, cacheControl);
    sendJson(res, 200, { Id: out.id, Key: out.key });
  }

  async function download(req: IncomingMessage, res: ServerResponse, bucket: string, name: string) {
    const claims = await caller(req);
    const f = await store.get(claims, bucket, name);
    res.writeHead(200, {
      'content-type': f.mime,
      'content-length': f.size,
      'cache-control': f.cacheControl ?? 'no-cache',
      ...(f.etag ? { etag: f.etag } : {}),
      'x-content-type-options': 'nosniff',
      // HTML 첨부를 주소로 열어도 스크립트가 돌지 않게 한다
      'content-security-policy': "sandbox; default-src 'none'",
    });
    if (req.method === 'HEAD') {
      f.stream.destroy();
      res.end();
      return;
    }
    f.stream.on('error', () => res.destroy());
    f.stream.pipe(res);
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const rest = url.pathname.slice('/storage/v1'.length);
    const m = req.method ?? 'GET';
    const segs = rest.split('/').slice(1); // '' 앞부분 제거
    if (segs[0] !== 'object') throw new StorageError(404, 'not_found', 'Not found');
    let i = 1;
    if (segs[1] === 'authenticated' && (m === 'GET' || m === 'HEAD')) i = 2;
    const bucket = segs[i] ?? '';
    if (!BUCKET_RE.test(bucket)) throw SE.bucketNotFound();
    const pathSegs = segs.slice(i + 1);

    if (m === 'DELETE' && pathSegs.length === 0) {
      const claims = await caller(req);
      const body = await readJson(req, 256 * 1024);
      return sendJson(res, 200, await store.remove(claims, bucket, body.prefixes));
    }
    const name = decodeObjectPath(pathSegs);
    if (!name) throw SE.invalidKey();
    if (m === 'POST' && i === 1) return upload(req, res, bucket, name);
    if (m === 'GET' || m === 'HEAD') return download(req, res, bucket, name);
    throw new StorageError(405, 'Method not allowed', 'Method not allowed');
  }

  return async (req, res, url) => {
    try {
      await route(req, res, url);
    } catch (e) {
      if (e instanceof StorageError) return sendJson(res, e.status, e.body());
      if (e instanceof BodyTooLarge) return sendJson(res, 413, SE.tooLarge().body());
      if (e instanceof SyntaxError) return sendJson(res, 400, { statusCode: '400', error: 'Invalid Input', message: 'Invalid JSON body' });
      throw e;
    }
  };
}
