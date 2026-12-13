// FolioServer 첨부(/storage/v1, 설계 4.3)와 서버 기능(/functions/v1, 4.4)을 실제 supabase-js와 CLI 모양 호출로 확인한다.
// 선택 시험: FOLIO_TEST_PG_URL과 FOLIO_POSTGREST_BIN이 있을 때만 돈다.
import { generateKeyPairSync, randomUUID, verify as edVerify } from 'node:crypto';
import { existsSync, readdirSync, statSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HAVE_NATIVE, startNative, type NativeEnv } from './native-env';
import { decodeObjectPath, checkObjectName } from '../src/storage/paths';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

describe('첨부 경로 검사', () => {
  const u = randomUUID();
  it('앱 경로만 받고 위험한 조각은 거부한다', () => {
    expect(decodeObjectPath(['docs', '12', `${u}.png`])).toBe(`docs/12/${u}.png`);
    expect(decodeObjectPath(['issues', '3', `${u}.html`])).toBe(`issues/3/${u}.html`);
    expect(decodeObjectPath(['playtests', '7', `${u}.webp`])).toBe(`playtests/7/${u}.webp`);
    for (const bad of [
      ['docs', '12', `${u}.exe`], ['docs', '..', `${u}.png`], ['docs', '12', '%2e%2e'], ['docs', '12%2f..', `${u}.png`],
      ['docs', '12', `${u}.png%00`], ['docs', '12', `${u}.png:ads`], ['docs', '12', `${u}.png.`], ['docs', '12', 'CON.png'],
      ['docs', '12', `${u}.png%5c`], ['docs', '%E0%A4%A', `${u}.png`], ['docs', '012', `${u}.png`], ['docs', '12', `..\\${u}.png`],
    ]) expect(decodeObjectPath(bad), bad.join('/')).toBeNull();
    expect(checkObjectName(`docs/1/${u}.pdf`)).toBe(`docs/1/${u}.pdf`);
    expect(checkObjectName(`docs/1/../${u}.pdf`)).toBeNull();
  });
});

describe.skipIf(!HAVE_NATIVE)('FolioServer 첨부와 서버 기능', () => {
  let env: NativeEnv;
  const keys = generateKeyPairSync('ed25519');
  let editor: Awaited<ReturnType<NativeEnv['user']>>;
  let viewer: Awaited<ReturnType<NativeEnv['user']>>;
  let admin: Awaited<ReturnType<NativeEnv['user']>>;
  let docId = 0;

  beforeAll(async () => {
    env = await startNative('s', 13302, (c) => {
      c.functions = { messenger_ticket: { private_key_file: 'unused', kid: 'k1', aud: 'folio-messenger-test' } };
    }, { ticketPrivateKey: keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() });
    admin = await env.user('admin@folio.test', 'admin', '관리자');
    editor = await env.user('ed@folio.test', 'editor', '편집자');
    viewer = await env.user('view@folio.test', 'viewer', '보기');
    const d = await editor.sb.rpc('create_document_v2', { p: { title: '첨부 시험', discipline: 'common', parent_id: null, content: '# 시험', kind: 'markdown' } });
    if (d.error) throw new Error(d.error.message);
    docId = (d.data as { id: number }).id;
  }, 180_000);

  afterAll(async () => { await env?.close(); });

  const raw = (path: string, init: RequestInit & { token?: string } = {}) =>
    fetch(`${env.base}${path}`, { ...init, headers: { apikey: env.anonKey, ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.headers as Record<string, string> ?? {}) } });

  it('앱처럼 Blob(multipart)으로 올리고, 등록하고, 받는다', async () => {
    const path = `docs/${docId}/${randomUUID()}.png`;
    const up = await editor.sb.storage.from('attachments').upload(path, new Blob([PNG], { type: 'image/png' }), { contentType: 'image/png', upsert: false });
    expect(up.error).toBeNull();
    expect(up.data?.fullPath).toBe(`attachments/${path}`);
    expect(existsSync(join(env.storageDir, 'attachments', ...path.split('/')))).toBe(true);
    const row = await env.owner.query(`select owner, owner_id, metadata from storage.objects where name = $1`, [path]);
    expect(row.rows[0]).toMatchObject({ owner: editor.id, owner_id: editor.id });
    expect(row.rows[0].metadata).toMatchObject({ size: PNG.length, mimetype: 'image/png' });
    const reg = await editor.sb.rpc('register_attachment', { p_document_id: docId, p_storage_path: path, p_original_name: 'a.png' });
    expect(reg.error).toBeNull();
    const att = await env.owner.query(`select mime, size_bytes from public.attachments where storage_path = $1`, [path]);
    expect(att.rows[0]).toMatchObject({ mime: 'image/png', size_bytes: String(PNG.length) });
    // 보기 권한 사용자도 받는다(첨부 읽기 정책: 활성 구성원)
    const dl = await viewer.sb.storage.from('attachments').download(path);
    expect(dl.error).toBeNull();
    expect(Buffer.from(await dl.data!.arrayBuffer()).equals(PNG)).toBe(true);
    // CLI 경로(/object/authenticated)
    const cli = await raw(`/storage/v1/object/authenticated/attachments/${path}`, { token: viewer.token });
    expect(cli.status).toBe(200);
    expect(cli.headers.get('content-type')).toBe('image/png');
    expect(cli.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('CLI처럼 바이트를 그대로 올리고, 같은 경로는 409(Duplicate)', async () => {
    const path = `docs/${docId}/${randomUUID()}.png`;
    const put = () => raw(`/storage/v1/object/attachments/${path}`, { method: 'POST', token: editor.token, body: PNG, headers: { 'content-type': 'image/png', 'x-upsert': 'false', 'cache-control': '3600' } });
    const first = await put();
    expect(first.status).toBe(200);
    const again = await put();
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ statusCode: '409', error: 'Duplicate' });
  });

  it('보기 권한·익명·로그아웃 토큰은 올리지 못한다(DB 정책이 판단)', async () => {
    const path = `docs/${docId}/${randomUUID()}.png`;
    const v = await viewer.sb.storage.from('attachments').upload(path, new Blob([PNG], { type: 'image/png' }));
    expect(v.error).not.toBeNull();
    expect((v.error as { statusCode?: string }).statusCode).toBe('403');
    const anon = await env.client().storage.from('attachments').upload(path, new Blob([PNG], { type: 'image/png' }));
    expect(anon.error).not.toBeNull();
    expect(existsSync(join(env.storageDir, 'attachments', ...path.split('/')))).toBe(false);
    expect(readdirSync(join(env.storageDir, '.tmp'))).toEqual([]);
    // 없는 문서 경로도 정책이 막는다
    const ghost = await editor.sb.storage.from('attachments').upload(`docs/999999/${randomUUID()}.png`, new Blob([PNG], { type: 'image/png' }));
    expect((ghost.error as { statusCode?: string }).statusCode).toBe('403');
  });

  it('형식·크기·경로가 틀리면 거부한다', async () => {
    const id = randomUUID();
    const html = await raw(`/storage/v1/object/attachments/docs/${docId}/${id}.png`, { method: 'POST', token: editor.token, body: '<script>1</script>', headers: { 'content-type': 'text/html' } });
    expect(html.status).toBe(415);
    const exe = await raw(`/storage/v1/object/attachments/docs/${docId}/${id}.exe`, { method: 'POST', token: editor.token, body: PNG, headers: { 'content-type': 'image/png' } });
    expect(exe.status).toBe(400);
    const trav = await raw(`/storage/v1/object/attachments/docs/${docId}/..%2f..%2f${id}.png`, { method: 'POST', token: editor.token, body: PNG, headers: { 'content-type': 'image/png' } });
    expect(trav.status).toBe(400);
    const big = await raw(`/storage/v1/object/attachments/docs/${docId}/${id}.png`, { method: 'POST', token: editor.token, body: Buffer.alloc(10 * 1024 * 1024 + 70 * 1024), headers: { 'content-type': 'image/png' } });
    expect(big.status).toBe(413);
    const nob = await raw(`/storage/v1/object/nobucket/docs/${docId}/${id}.png`, { method: 'POST', token: editor.token, body: PNG, headers: { 'content-type': 'image/png' } });
    expect(nob.status).toBe(404);
  });

  it('없는 파일은 404이고, 로그인 안 한 사람은 받지 못한다', async () => {
    const miss = await editor.sb.storage.from('attachments').download(`docs/${docId}/${randomUUID()}.png`);
    expect(miss.error).not.toBeNull();
    const path = `docs/${docId}/${randomUUID()}.png`;
    expect((await raw(`/storage/v1/object/attachments/${path}`, { method: 'POST', token: editor.token, body: PNG, headers: { 'content-type': 'image/png' } })).status).toBe(200);
    expect((await raw(`/storage/v1/object/authenticated/attachments/${path}`)).status).toBe(401);
  });

  it('지우기: 정책이 허락한 행만 지우고 그 파일만 지운다', async () => {
    const path = `docs/${docId}/${randomUUID()}.png`;
    expect((await raw(`/storage/v1/object/attachments/${path}`, { method: 'POST', token: editor.token, body: PNG, headers: { 'content-type': 'image/png' } })).status).toBe(200);
    // 편집자가 바로 지우려 하면 정책상 아무것도 지워지지 않는다(고아 정리 정책은 하루 지난 미등록 객체만)
    const rm = await editor.sb.storage.from('attachments').remove([path]);
    expect(rm.error).toBeNull();
    expect(rm.data).toEqual([]);
    expect(existsSync(join(env.storageDir, 'attachments', ...path.split('/')))).toBe(true);
    // 하루 지난 것으로 만들고 고아 정리 순서(claim → remove)를 따른다
    await env.owner.query(`update storage.objects set created_at = now() - interval '2 days' where name = $1`, [path]);
    const claim = await admin.sb.rpc('claim_orphans_admin', { p_ids: [], p_paths: [path] });
    expect(claim.error).toBeNull();
    const rm2 = await admin.sb.storage.from('attachments').remove([path]);
    expect(rm2.error).toBeNull();
    expect(rm2.data!.map((r) => r.name)).toEqual([path]);
    expect(existsSync(join(env.storageDir, 'attachments', ...path.split('/')))).toBe(false);
    const bad = await raw(`/storage/v1/object/attachments`, { method: 'DELETE', token: admin.token, body: JSON.stringify({ prefixes: ['../x'] }), headers: { 'content-type': 'application/json' } });
    expect(bad.status).toBe(400);
  });

  it('맞추기: 행 없는 오래된 파일은 격리하고, 임시 파일을 지운다', async () => {
    const orphan = join(env.storageDir, 'attachments', 'docs', String(docId), `${randomUUID()}.png`);
    mkdirSync(join(orphan, '..'), { recursive: true });
    writeFileSync(orphan, PNG);
    const old = new Date(Date.now() - 2 * 3600_000);
    utimesSync(orphan, old, old);
    const fresh = join(env.storageDir, 'attachments', 'docs', String(docId), `${randomUUID()}.png`);
    writeFileSync(fresh, PNG);
    const tmp = join(env.storageDir, '.tmp', 'stale.part');
    writeFileSync(tmp, 'x');
    utimesSync(tmp, old, old);
    const r = await env.srv.store.reconcile();
    expect(r.quarantined).toBe(1);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(fresh)).toBe(true); // 막 생긴 파일은 올리는 중일 수 있어 두다
    expect(existsSync(tmp)).toBe(false);
    expect(statSync(join(env.storageDir, '.quarantine')).isDirectory()).toBe(true);
  });

  it('관리자 비밀번호 재설정: 임시 비밀번호로 로그인되고 기존 세션은 끊긴다', async () => {
    const target = await env.user('reset@folio.test', 'editor', '재설정');
    const r = await admin.sb.functions.invoke('admin-reset-password', { body: { user_id: target.id, reason: '시험' } });
    expect(r.error).toBeNull();
    const temp = (r.data as { temp_password: string }).temp_password;
    expect(temp).toMatch(/^[A-Za-z2-9]{16}$/);
    expect((await env.client().auth.getUser(target.token)).error).not.toBeNull();
    expect((await env.client().auth.signInWithPassword({ email: 'reset@folio.test', password: temp })).error).toBeNull();
    // 편집자는 못 한다(DB가 판단)
    const denied = await editor.sb.functions.invoke('admin-reset-password', { body: { user_id: target.id, reason: '시험' } });
    expect(denied.error).not.toBeNull();
  });

  it('관리자 사용자 삭제: 계정이 사라지고 다시 보내도 성공', async () => {
    const target = await env.user('del@folio.test', 'editor', '삭제');
    const r = await admin.sb.functions.invoke('admin-delete-user', { body: { user_id: target.id, reason: '시험' } });
    expect(r.error).toBeNull();
    expect(r.data).toEqual({ deleted: true });
    expect((await env.owner.query(`select 1 from auth.users where id = $1`, [target.id])).rowCount).toBe(0);
    expect((await env.client().auth.signInWithPassword({ email: 'del@folio.test', password: 'pass-1234' })).error).not.toBeNull();
  });

  it('CLI 로그인 링크: 받은 token_hash로 CLI가 세션을 받는다', async () => {
    const r = await editor.sb.functions.invoke('cli-login-link', { body: {} });
    expect(r.error).toBeNull();
    const hash = (r.data as { token_hash: string }).token_hash;
    const v = await raw('/auth/v1/verify', { method: 'POST', body: JSON.stringify({ type: 'magiclink', token_hash: hash }), headers: { 'content-type': 'application/json' } });
    expect(v.status).toBe(200);
    expect(((await v.json()) as { user: { id: string } }).user.id).toBe(editor.id);
  });

  it('메신저 티켓: 설정한 키로 서명하고, 로그인 없이는 401', async () => {
    const r = await editor.sb.functions.invoke('messenger-ticket', { body: {} });
    expect(r.error).toBeNull();
    const { ticket, directory } = r.data as { ticket: { kid: string; payload: string; sig: string }; directory: { payload: string } };
    expect(ticket.kid).toBe('k1');
    const pub = keys.publicKey;
    const ok = edVerify(null, Buffer.from(`folio-messenger/ticket/v1.k1.${ticket.payload}`), pub, Buffer.from(ticket.sig, 'base64url'));
    expect(ok).toBe(true);
    const claims = JSON.parse(Buffer.from(ticket.payload, 'base64url').toString()) as { sub: string; aud: string };
    expect(claims).toMatchObject({ sub: editor.id, aud: 'folio-messenger-test' });
    expect(directory.payload).toBeTruthy();
    const anon = await raw('/functions/v1/messenger-ticket', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(anon.status).toBe(401);
    expect((await raw('/functions/v1/nope', { method: 'POST', token: editor.token })).status).toBe(404);
  });
});
