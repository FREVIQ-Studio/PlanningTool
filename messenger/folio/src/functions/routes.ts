// /functions/v1 경로(설계 4.4). supabase/functions/*/handler.ts를 그대로 부르고, Deno용 index.ts 대신
// 의존성(호출자 확인, service 전용 RPC, Auth 관리)을 이 서버 안에서 채운다. service 키는 없다:
// RPC는 folio_server 연결에서 역할을 service_role로 바꿔 부른다.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { webcrypto } from 'node:crypto';
import { handleDelete } from '../../../../supabase/functions/admin-delete-user/handler';
import { handleReset, makeTempPassword } from '../../../../supabase/functions/admin-reset-password/handler';
import { handleLink } from '../../../../supabase/functions/cli-login-link/handler';
import { createSigner, handleTicket, type Signer } from '../../../../supabase/functions/messenger-ticket/handler';
import { AuthError, type AuthService } from '../auth/service';
import type { Db } from '../db/pool';
import { BodyTooLarge, readBody, sendJson, type Handler, type LogSink } from '../http/server';

type RpcResult = { data: unknown; error: { code?: string; message: string } | null };

/** 함수마다 부를 수 있는 RPC(인자 이름까지). 이 밖의 것은 부르지 않는다 */
const RPC_ALLOW: Record<string, readonly string[]> = {
  admin_begin_delete_user: ['p_actor', 'p_target', 'p_reason'],
  admin_complete_delete_user: ['p_actor', 'p_target'],
  admin_begin_password_reset: ['p_target', 'p_actor', 'p_reason'],
  admin_complete_password_reset: ['p_reset_id'],
  admin_fail_password_reset: ['p_reset_id', 'p_error'],
  app_cli_login_check: ['p_actor'],
  app_messenger_ticket_check: ['p_actor'],
};

export interface TicketConfig {
  privateKey: string;
  kid: string;
  aud: string;
}

export function functionRoutes(db: Db, auth: AuthService, opts: { ticket: TicketConfig | null; log: LogSink }): Handler {
  const getCaller = async (token: string) => {
    try {
      const { user } = await auth.requireSession(token);
      return { id: user.id };
    } catch (e) {
      if (e instanceof AuthError) return null;
      throw e;
    }
  };

  const rpc = async (fn: string, args: Record<string, unknown>): Promise<RpcResult> => {
    const allowed = RPC_ALLOW[fn];
    const keys = Object.keys(args);
    if (!allowed || keys.some((k) => !allowed.includes(k))) return { data: null, error: { message: 'rpc not allowed' } };
    const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
    try {
      const r = await db.asUser({}, (c) => c.query<{ r: unknown }>(sql, keys.map((k) => args[k])), 'service_role');
      return { data: r.rows[0]?.r ?? null, error: null };
    } catch (e) {
      const pe = e as { code?: string; message?: string };
      return { data: null, error: { code: pe.code, message: pe.message ?? 'error' } };
    }
  };

  const random = (n: number) => webcrypto.getRandomValues(new Uint32Array(n));
  let signer: Promise<Signer> | null = null;

  const handlers: Record<string, (r: Request) => Promise<Response>> = {
    'admin-delete-user': (r) => handleDelete(r, {
      getCaller,
      rpc,
      deleteAuthUser: async (uid) => {
        try {
          await auth.deleteUser(uid);
          return { error: null };
        } catch (e) {
          if (e instanceof AuthError) return { error: { message: e.message, status: e.status } };
          return { error: { message: 'delete failed' } };
        }
      },
    }),
    'admin-reset-password': (r) => handleReset(r, {
      getCaller,
      rpc,
      setPassword: async (uid, pw) => {
        try {
          await auth.setPassword(uid, pw, null);
          return { error: null };
        } catch (e) {
          return { error: { message: e instanceof Error ? e.message : 'failed' } };
        }
      },
      tempPassword: () => makeTempPassword(random),
    }),
    'cli-login-link': (r) => handleLink(r, {
      getCaller,
      rpc,
      generateMagicLink: async (email) => {
        try {
          const u = await auth.findUserByEmail(email);
          if (!u) return { hashedToken: null, error: { message: 'user not found' } };
          return { hashedToken: await auth.generateMagiclink(u.id), error: null };
        } catch (e) {
          return { hashedToken: null, error: { message: e instanceof Error ? e.message : 'failed' } };
        }
      },
    }),
    'messenger-ticket': async (r) => {
      const t = opts.ticket;
      if (!t) return Response.json({ message: '함수 실행 환경 변수가 없습니다.' }, { status: 500 });
      signer ??= createSigner(t.privateKey, t.kid);
      let s: Signer;
      try {
        s = await signer;
      } catch {
        signer = null;
        opts.log.error('functions.ticket_key_invalid');
        return Response.json({ message: '함수 실행 환경 변수가 없습니다.' }, { status: 500 });
      }
      return handleTicket(r, { getCaller, rpc, signer: s, aud: t.aud });
    },
  };

  return async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    const name = url.pathname.slice('/functions/v1/'.length);
    const h = handlers[name];
    if (!h) return sendJson(res, 404, { message: 'Function not found' });
    let body: Buffer | undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try {
        body = await readBody(req, 64 * 1024);
      } catch (e) {
        if (e instanceof BodyTooLarge) return sendJson(res, 413, { message: '요청이 너무 큽니다.' });
        throw e;
      }
    }
    const headers = new Headers();
    for (const k of ['authorization', 'content-type']) {
      const v = req.headers[k];
      if (typeof v === 'string') headers.set(k, v);
    }
    const out = await h(new Request(`http://folio.local${url.pathname}`, { method: req.method, headers, body }));
    const buf = Buffer.from(await out.arrayBuffer());
    const hdr: Record<string, string> = {};
    out.headers.forEach((v, k) => {
      // CORS는 HTTP 층이 허용 Origin에만 붙인다(함수의 '*'는 쓰지 않는다)
      if (!k.startsWith('access-control-')) hdr[k] = v;
    });
    hdr['content-length'] = String(buf.length);
    res.writeHead(out.status, hdr);
    res.end(buf);
  };
}
