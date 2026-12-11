// CLI e2e용 PGlite 위 PostgREST·Auth·Storage·Edge(cli-login-link) 흉내. 127.0.0.1에서만 연다.
// 실제 마이그레이션을 그대로 적용하고, 요청마다 트랜잭션 안에서 authenticated 역할·JWT claims·request.headers를 넣는다.
// 실제 Supabase와 다른 점: 토큰은 불투명 문자열이고, 필터 문법은 CLI가 쓰는 부분만 지원한다.
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { openLite } from './load.mjs';

const IDENT = /^[a-z_][a-z0-9_]*$/;
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});

function pgError(res, e) {
  const code = e.code ?? 'XX000';
  const m = /^PT(\d{3})$/.exec(code);
  const status = m ? Number(m[1]) : code === '42501' ? 403 : code === 'P0001' ? 400 : 400;
  json(res, status, { code, message: e.message, details: e.detail ?? null, hint: e.hint ?? null });
}

// edges: 시험이 더하는 Edge Function 흉내 { 이름: async ({ uid, sql }) => 응답 JSON }. 오류는 { status, code, message }를 던진다.
export async function startLite({ accessTtl = 3600, edges = {} } = {}) {
  const db = await openLite();
  // 직렬화: PGlite는 연결이 하나다
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  const users = new Map();       // email → { id, password }
  const access = new Map();      // token → { uid, exp }
  const refresh = new Map();     // token → uid
  const magic = new Map();       // token_hash → { uid, exp }
  const objects = new Map();     // storage path → Buffer
  const key = 'lite-publishable-key';
  const fnMeta = new Map();

  const r = await db.query(`select p.proname, p.proretset, t.typname as rettype, t.typtype,
      coalesce(p.proargnames, '{}') as names, coalesce(p.proargmodes::text[], '{}') as modes,
      array(select format_type(x, null) from unnest(p.proargtypes) x) as types, p.pronargs
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_type t on t.oid = p.prorettype
    where n.nspname = 'public'`);
  for (const f of r.rows) {
    const inNames = f.names.filter((_, i) => !f.modes.length || f.modes[i] === 'i' || f.modes[i] === 'b').slice(0, f.pronargs);
    fnMeta.set(f.proname, { args: inNames.map((n, i) => ({ name: n, type: f.types[i] })), set: f.proretset, rettype: f.rettype, composite: f.typtype === 'c' || f.rettype === 'record' });
  }

  function session(uid) {
    const at = `lite-at-${randomBytes(24).toString('hex')}`;
    const rt = `lite-rt-${randomBytes(24).toString('hex')}`;
    const exp = Math.floor(Date.now() / 1000) + accessTtl;
    access.set(at, { uid, exp });
    refresh.set(rt, uid);
    return { access_token: at, refresh_token: rt, token_type: 'bearer', expires_in: accessTtl, expires_at: exp, user: { id: uid } };
  }

  function caller(req) {
    const auth = String(req.headers.authorization ?? '');
    const tok = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (req.headers.apikey !== key) return { error: [401, { message: 'Invalid API key' }] };
    if (!tok || tok === key) return { uid: null };
    const a = access.get(tok);
    if (!a) return { error: [401, { code: 'PGRST301', message: 'JWT invalid' }] };
    if (a.exp * 1000 < Date.now()) return { error: [401, { code: 'PGRST301', message: 'JWT expired' }] };
    return { uid: a.uid };
  }

  async function asUser(uid, headers, fn, role) {
    return serial(() => db.transaction(async (tx) => {
      await tx.query(`set local role ${role ?? (uid ? 'authenticated' : 'anon')}`);
      const hdr = Object.fromEntries(Object.entries(headers).filter(([k]) => k.startsWith('x-') || k === 'user-agent').map(([k, v]) => [k.toLowerCase(), String(v)]));
      await tx.query(`select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('request.jwt.claim.sub', $3, true)`,
        [JSON.stringify(uid ? { sub: uid, role: role ?? 'authenticated' } : { role: role ?? 'anon' }), JSON.stringify(hdr), uid ?? '']);
      return fn(tx);
    }));
  }

  function argExpr(a, i) {
    if (a.type === 'jsonb' || a.type === 'json') return `$${i}::${a.type}`;
    if (a.type.endsWith('[]')) return `array(select jsonb_array_elements_text($${i}::jsonb))::${a.type}`;
    return `$${i}::${a.type}`;
  }

  async function rpc(req, res, name, body) {
    const meta = fnMeta.get(name);
    const c = caller(req);
    if (c.error) return json(res, ...c.error);
    if (!meta) return json(res, 404, { code: 'PGRST202', message: `Could not find the function public.${name}` });
    const input = body.length ? JSON.parse(body.toString('utf8')) : {};
    const known = new Set(meta.args.map((a) => a.name));
    for (const k of Object.keys(input)) if (!known.has(k)) return json(res, 404, { code: 'PGRST202', message: `Could not find the function public.${name}(${Object.keys(input).join(', ')})` });
    const params = [], parts = [];
    for (const a of meta.args) {
      if (!(a.name in input)) continue;
      const v = input[a.name];
      params.push(v === null ? null : (a.type === 'jsonb' || a.type === 'json' || a.type.endsWith('[]')) ? JSON.stringify(v) : String(v));
      parts.push(`${a.name} => ${argExpr(a, params.length)}`);
    }
    const call = `public.${name}(${parts.join(', ')})`;
    let sql;
    if (meta.rettype === 'void') sql = `select ${call} is null as _`;
    else if (meta.set && meta.composite) sql = `select coalesce(json_agg(t), '[]')::text as r from ${call} t`;
    else if (meta.set) sql = `select coalesce(json_agg(t.v), '[]')::text as r from ${call} as t(v)`;
    else if (meta.composite) sql = `select coalesce(json_agg(t), '[]')::text as r from ${call} t`;
    else sql = `select to_json(${call})::text as r`;
    try {
      const out = await asUser(c.uid, req.headers, (tx) => tx.query(sql, params));
      if (meta.rettype === 'void') return json(res, 200, 'null');
      return json(res, 200, out.rows[0]?.r ?? 'null');
    } catch (e) { return pgError(res, e); }
  }

  function splitTop(s) {
    const out = []; let depth = 0, cur = '', q = false;
    for (const ch of s) {
      if (ch === '"') q = !q;
      if (!q && ch === '(') depth++;
      if (!q && ch === ')') depth--;
      if (!q && depth === 0 && ch === ',') { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }

  function colExpr(k) {
    const m = /^([a-z_][a-z0-9_]*)(?:->>([a-z_][a-z0-9_]*))?$/.exec(k);
    if (!m) throw Object.assign(new Error(`bad column ${k}`), { code: 'PGRST100' });
    return m[2] ? `"${m[1]}"->>'${m[2]}'` : `"${m[1]}"`;
  }

  function cond(col, spec, params) {
    let neg = false;
    if (spec.startsWith('not.')) { neg = true; spec = spec.slice(4); }
    const dot = spec.indexOf('.');
    const op = spec.slice(0, dot), val = spec.slice(dot + 1);
    const c = colExpr(col);
    let sql;
    const p = (v) => { params.push(v); return `$${params.length}`; };
    switch (op) {
      case 'eq': sql = `${c} = ${p(val)}`; break;
      case 'neq': sql = `${c} <> ${p(val)}`; break;
      case 'gt': sql = `${c} > ${p(val)}`; break;
      case 'gte': sql = `${c} >= ${p(val)}`; break;
      case 'lt': sql = `${c} < ${p(val)}`; break;
      case 'lte': sql = `${c} <= ${p(val)}`; break;
      case 'like': sql = `${c}::text like ${p(val.replace(/\*/g, '%'))}`; break;
      case 'ilike': sql = `${c}::text ilike ${p(val.replace(/\*/g, '%'))}`; break;
      case 'is': sql = `${c} is ${({ null: 'null', true: 'true', false: 'false' })[val] ?? 'null'}`; break;
      case 'in': {
        const items = splitTop(val.replace(/^\(|\)$/g, '')).map((x) => x.replace(/^"|"$/g, ''));
        sql = `${c}::text = any(${p(items)}::text[])`; break;
      }
      default: throw Object.assign(new Error(`unsupported op ${op}`), { code: 'PGRST100' });
    }
    return neg ? `not (${sql})` : sql;
  }

  async function select(req, res, rel, qs) {
    const c = caller(req);
    if (c.error) return json(res, ...c.error);
    if (!IDENT.test(rel)) return json(res, 404, { code: '42P01', message: 'relation not found' });
    try {
      const params = [];
      const cols = (qs.get('select') ?? '*').split(',').map((s) => s.trim()).map((s) => s === '*' ? '*' : colExpr(s)).join(', ');
      const where = [];
      for (const [k, v] of qs) {
        if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
        if (k === 'or') {
          const items = splitTop(v.replace(/^\(|\)$/g, '')).map((x) => { const i = x.indexOf('.'); return cond(x.slice(0, i), x.slice(i + 1), params); });
          where.push(`(${items.join(' or ')})`);
          continue;
        }
        where.push(cond(k, v, params));
      }
      const order = (qs.get('order') ?? '').split(',').filter(Boolean).map((o) => {
        const [col, dir] = o.split('.');
        return `${colExpr(col)} ${dir === 'desc' ? 'desc' : 'asc'}`;
      });
      const limit = qs.get('limit') ? ` limit ${Math.min(Number(qs.get('limit')) || 0, 10000)}` : '';
      const sql = `select coalesce(json_agg(t), '[]')::text as r from (select ${cols} from public."${rel}"${where.length ? ` where ${where.join(' and ')}` : ''}${order.length ? ` order by ${order.join(', ')}` : ''}${limit}) t`;
      const out = await asUser(c.uid, req.headers, (tx) => tx.query(sql, params));
      return json(res, 200, out.rows[0].r);
    } catch (e) { return pgError(res, e); }
  }

  async function auth(req, res, path, qs, body) {
    if (req.headers.apikey !== key) return json(res, 401, { message: 'Invalid API key' });
    const b = body.length ? JSON.parse(body.toString('utf8')) : {};
    if (path === '/auth/v1/token' && qs.get('grant_type') === 'password') {
      const u = users.get(String(b.email ?? '').toLowerCase());
      if (!u || u.password !== b.password) return json(res, 400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      return json(res, 200, session(u.id));
    }
    if (path === '/auth/v1/token' && qs.get('grant_type') === 'refresh_token') {
      const uid = refresh.get(b.refresh_token);
      if (!uid) return json(res, 400, { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' });
      refresh.delete(b.refresh_token);
      return json(res, 200, session(uid));
    }
    if (path === '/auth/v1/verify') {
      const m = magic.get(b.token_hash);
      if (b.type !== 'magiclink' || !m || m.exp < Date.now()) return json(res, 403, { error_code: 'otp_expired', msg: 'Token has expired or is invalid' });
      magic.delete(b.token_hash);
      return json(res, 200, session(m.uid));
    }
    const c = caller(req);
    if (c.error || !c.uid) return json(res, 401, { message: 'not logged in' });
    if (path === '/auth/v1/user' && req.method === 'PUT') {
      for (const u of users.values()) if (u.id === c.uid) u.password = b.password;
      return json(res, 200, { id: c.uid });
    }
    if (path === '/auth/v1/logout') {
      access.delete(String(req.headers.authorization).slice(7));
      return json(res, 204);
    }
    return json(res, 404, { message: 'not found' });
  }

  async function storage(req, res, path, body) {
    const c = caller(req);
    if (c.error) return json(res, ...c.error);
    const up = /^\/storage\/v1\/object\/attachments\/(.+)$/.exec(path);
    const down = /^\/storage\/v1\/object\/authenticated\/attachments\/(.+)$/.exec(path);
    if (req.method === 'POST' && up) {
      const name = decodeURIComponent(up[1]);
      const mime = String(req.headers['content-type'] ?? 'application/octet-stream');
      const [bucket] = (await db.query(`select file_size_limit, allowed_mime_types from storage.buckets where id = 'attachments'`)).rows;
      if (bucket.allowed_mime_types && !bucket.allowed_mime_types.includes(mime)) return json(res, 400, { statusCode: '415', error: 'invalid_mime_type', message: `mime type ${mime} is not supported` });
      if (bucket.file_size_limit && body.length > bucket.file_size_limit) return json(res, 413, { statusCode: '413', error: 'Payload too large' });
      try {
        await asUser(c.uid, req.headers, (tx) => tx.query(`insert into storage.objects (bucket_id, name, owner, owner_id, metadata) values ('attachments', $1, $2, $3, $4)`,
          [name, c.uid, c.uid, JSON.stringify({ size: body.length, mimetype: mime })]));
      } catch (e) {
        if (e.code === '23505') return json(res, 409, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
        if (e.code === '42501') return json(res, 403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
        return pgError(res, e);
      }
      objects.set(name, body);
      return json(res, 200, { Key: `attachments/${name}`, Id: randomUUID() });
    }
    if (req.method === 'GET' && down) {
      const name = decodeURIComponent(down[1]);
      const rows = await asUser(c.uid, req.headers, (tx) => tx.query(`select 1 from storage.objects where bucket_id = 'attachments' and name = $1`, [name]));
      if (!rows.rows.length || !objects.has(name)) return json(res, 400, { statusCode: '404', error: 'not_found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(objects.get(name));
    }
    if (req.method === 'DELETE' && path === '/storage/v1/object/attachments') {
      const { prefixes } = JSON.parse(body.toString('utf8'));
      // Storage API 경로만 직접 삭제 보호를 푼다(실제 Supabase와 같다)
      const out = await asUser(c.uid, req.headers, async (tx) => {
        await tx.query(`select set_config('storage.allow_delete_query', 'true', true)`);
        return tx.query(`delete from storage.objects where bucket_id = 'attachments' and name = any($1::text[]) returning name`, [prefixes]);
      });
      for (const r of out.rows) objects.delete(r.name);
      return json(res, 200, out.rows);
    }
    return json(res, 404, { message: 'not found' });
  }

  // Edge cli-login-link: supabase/functions/cli-login-link와 같은 순서(호출자 확인 → DB 검사 → 본인 매직 링크 해시)
  async function edge(req, res, name) {
    const c = caller(req);
    if (Object.hasOwn(edges, name)) {
      if (c.error || !c.uid) return json(res, 401, { message: '로그인이 필요합니다.' });
      try {
        return json(res, 200, await edges[name]({ uid: c.uid, sql: (q, p) => serial(() => db.query(q, p)) }));
      } catch (e) {
        return json(res, e.status ?? 400, { code: e.code ?? 'PT400', message: e.message, details: e.details ?? null });
      }
    }
    if (name !== 'cli-login-link') return json(res, 404, { message: 'function not found' });
    if (c.error || !c.uid) return json(res, 401, { message: '로그인이 필요합니다.' });
    try {
      await asUser(null, {}, (tx) => tx.query('select public.app_cli_login_check($1) as email', [c.uid]), 'service_role');
    } catch (e) {
      return json(res, /^PT(\d{3})$/.test(e.code) ? Number(e.code.slice(2)) : 400, { code: e.code, message: e.message });
    }
    const tokenHash = randomBytes(24).toString('hex');
    magic.set(tokenHash, { uid: c.uid, exp: Date.now() + 60_000 });
    return json(res, 200, { token_hash: tokenHash });
  }

  const server = createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      const body = await readBody(req);
      if (u.pathname.startsWith('/rest/v1/rpc/') && req.method === 'POST') return await rpc(req, res, u.pathname.slice('/rest/v1/rpc/'.length), body);
      if (u.pathname.startsWith('/rest/v1/') && req.method === 'GET') return await select(req, res, decodeURIComponent(u.pathname.slice('/rest/v1/'.length)), u.searchParams);
      if (u.pathname.startsWith('/auth/v1/')) return await auth(req, res, u.pathname, u.searchParams, body);
      if (u.pathname.startsWith('/storage/v1/')) return await storage(req, res, u.pathname, body);
      if (u.pathname.startsWith('/functions/v1/') && req.method === 'POST') return await edge(req, res, u.pathname.slice('/functions/v1/'.length));
      json(res, 404, { message: 'not found' });
    } catch (e) {
      json(res, 500, { message: String(e?.message ?? e) });
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    url, key, db, objects,
    async createUser(label, { role = 'viewer', status = 'active', password = 'Passw0rd!lite', meta = {} } = {}) {
      const id = randomUUID();
      const email = `${label}@planning.test`;
      await serial(async () => {
        await db.query(`insert into auth.users (id, email, raw_user_meta_data, aud, role) values ($1, $2, $3, 'authenticated', 'authenticated')`, [id, email, JSON.stringify({ display_name: label, ...meta })]);
        await db.query(`update public.profiles set role = $2, status = $3 where id = $1`, [id, role, status]);
      });
      users.set(email, { id, password });
      return { id, email, password };
    },
    sql: (q, p) => serial(() => db.query(q, p)),
    expireAccessTokens() { for (const a of access.values()) a.exp = 0; },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const lite = await startLite();
  console.log(JSON.stringify({ url: lite.url, key: lite.key }));
}
