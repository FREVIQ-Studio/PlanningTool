// /auth/v1 경로 (GoTrue 부분 집합, 설계 4.2). 앱(supabase-js)과 pt CLI가 부르는 것만 둔다.
// 관리자 경로(/auth/v1/admin/*)는 열지 않는다. 관리자 기능은 서버 기능(functions)이 AuthService를 직접 부른다.
// 한도: 같은 공유기 아래 팀원은 같은 IP로 보이므로 실패만 센다. 주소별 15분 5회, IP별 15분 30회.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { FixedWindow } from '../../../server/src/ratelimit';
import { BodyTooLarge, bearer, clientIp, readJson, sendJson, type Handler } from '../http/server';
import { AE, AuthError, type AuthService } from './service';

const WINDOW_MS = 15 * 60_000;

export interface AuthRouteOptions {
  now?: () => number;
  emailFailLimit?: number;
  ipFailLimit?: number;
}

export function authRoutes(svc: AuthService, o: AuthRouteOptions = {}): { handler: Handler; sweep: () => void } {
  const clock = { now: o.now ?? (() => Date.now()) };
  const byEmail = new FixedWindow(o.emailFailLimit ?? 5, WINDOW_MS, clock);
  const byIp = new FixedWindow(o.ipFailLimit ?? 30, WINDOW_MS, clock);

  // 처리 중인 시도도 센다: 동시에 여러 개를 보내 실패가 세어지기 전에 한도를 넘기지 못하게 한다
  const inflight = new Map<string, number>();
  const pending = (k: string) => inflight.get(k) ?? 0;
  const limited = (ip: string, email?: string) =>
    byIp.count(ip) + pending(`ip:${ip}`) >= (o.ipFailLimit ?? 30)
    || (email !== undefined && byEmail.count(email) + pending(`em:${email}`) >= (o.emailFailLimit ?? 5));
  async function attempt<T>(ip: string, email: string | undefined, fn: () => Promise<T>): Promise<T> {
    const keys = [`ip:${ip}`, ...(email !== undefined ? [`em:${email}`] : [])];
    for (const k of keys) inflight.set(k, pending(k) + 1);
    try {
      return await fn();
    } finally {
      for (const k of keys) {
        const n = pending(k) - 1;
        if (n > 0) inflight.set(k, n);
        else inflight.delete(k);
      }
    }
  }

  /** 실패를 센다. 한도 검사는 limited()로 요청 앞에서 한다 */
  const fail = (ip: string, email?: string) => {
    byIp.hit(ip);
    if (email !== undefined) byEmail.hit(email);
  };

  const meta = (req: IncomingMessage) => ({ ip: clientIp(req), ua: String(req.headers['user-agent'] ?? '') });

  async function route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname.slice('/auth/v1'.length) || '/';
    const m = req.method ?? 'GET';
    const ip = clientIp(req);

    if (path === '/health' && m === 'GET') return sendJson(res, 200, { version: 'folio', name: 'GoTrue', description: 'Folio auth' });
    if (path === '/settings' && m === 'GET') {
      return sendJson(res, 200, { external: { email: true, phone: false }, disable_signup: false, mailer_autoconfirm: true, phone_autoconfirm: false, sms_provider: '', saml_enabled: false });
    }

    if (path === '/token' && m === 'POST') {
      const grant = url.searchParams.get('grant_type');
      const body = await readJson(req);
      if (grant === 'password') {
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (limited(ip, email)) throw AE.rateLimited();
        try {
          return sendJson(res, 200, await attempt(ip, email, () => svc.passwordGrant(body.email, body.password, meta(req))));
        } catch (e) {
          if (e instanceof AuthError && e.errorCode === 'invalid_credentials') fail(ip, email);
          throw e;
        }
      }
      if (grant === 'refresh_token') {
        if (limited(ip)) throw AE.rateLimited();
        try {
          return sendJson(res, 200, await attempt(ip, undefined, () => svc.refreshGrant(body.refresh_token)));
        } catch (e) {
          if (e instanceof AuthError && e.errorCode === 'refresh_token_not_found') fail(ip);
          throw e;
        }
      }
      throw new AuthError(400, 'unsupported_grant_type', 'unsupported_grant_type');
    }

    if (path === '/signup' && m === 'POST') {
      if (limited(ip)) throw AE.rateLimited();
      const body = await readJson(req);
      try {
        return sendJson(res, 200, await attempt(ip, undefined, () => svc.signup(body.email, body.password, body.data, meta(req))));
      } catch (e) {
        // 가입 코드가 틀린 것(트리거 거부)도 실패로 센다: 코드 맞히기 대비.
        // 이미 있는 주소도 센다: 응답으로 가입 여부를 알 수 있으므로 주소 목록 확인을 한도 안에 묶는다
        if (e instanceof AuthError && (e.errorCode === 'unexpected_failure' || e.errorCode === 'user_already_exists')) fail(ip);
        throw e;
      }
    }

    if (path === '/user' && m === 'GET') {
      const { user } = await svc.requireSession(bearer(req));
      return sendJson(res, 200, await svc.userResponse(user));
    }
    if (path === '/user' && m === 'PUT') {
      const body = await readJson(req);
      return sendJson(res, 200, await svc.updatePassword(bearer(req), body));
    }

    if (path === '/logout' && m === 'POST') {
      await readJson(req).catch(() => ({}));
      try {
        await svc.logout(bearer(req), url.searchParams.get('scope') ?? 'global');
      } catch (e) {
        // 이미 끊긴 세션의 로그아웃은 성공으로 본다(GoTrue와 같다)
        if (!(e instanceof AuthError) || (e.errorCode !== 'session_not_found' && e.errorCode !== 'bad_jwt')) throw e;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    if (path === '/verify' && m === 'POST') {
      if (limited(ip)) throw AE.rateLimited();
      const body = await readJson(req);
      try {
        return sendJson(res, 200, await attempt(ip, undefined, () => svc.verifyMagiclink(body.type, body.token_hash, meta(req))));
      } catch (e) {
        if (e instanceof AuthError && e.errorCode === 'otp_expired') fail(ip);
        throw e;
      }
    }

    throw new AuthError(404, 'not_found', 'Not found');
  }

  const handler: Handler = async (req, res, url) => {
    try {
      await route(req, res, url);
    } catch (e) {
      if (e instanceof AuthError) return sendJson(res, e.status, e.body());
      if (e instanceof BodyTooLarge) return sendJson(res, 413, { code: 413, error_code: 'request_too_large', msg: 'Request body too large' });
      if (e instanceof SyntaxError) return sendJson(res, 400, { code: 400, error_code: 'bad_json', msg: 'Could not parse request body as JSON' });
      throw e;
    }
  };

  return { handler, sweep: () => { byEmail.sweep(); byIp.sweep(); } };
}
