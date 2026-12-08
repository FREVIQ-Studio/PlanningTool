// 재배포 뒤 개발 Supabase의 폐기용 계정으로 실제 Auth를 검증한다.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from './lib/env.mjs';
import { openRemotePg } from './lib/pg.mjs';

const env = loadEnv(fileURLToPath(new URL('..', import.meta.url)));
const client = () => createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const admin = client();
const target = client();
const id = randomUUID();
const email = `reset-fixture-${id}@planningtool.test`;
const original = randomBytes(4).toString('hex');
const replacement = randomBytes(18).toString('base64url');
const assertOk = ({ error }, label) => assert.ok(!error, `${label} 실패 (${error?.context?.status ?? error?.code ?? 'ERROR'})`);
let db;

async function prepare() {
  await db.query('begin');
  try {
    await db.query(`insert into auth.users (
        id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
        raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new,
        email_change, email_change_token_current, reauthentication_token, phone_change, phone_change_token)
      values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated','authenticated',$2,
        extensions.crypt($3,extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}',
        $4, now(), now(), '', '', '', '', '', '', '', '')`,
      [id, email, original, { display_name: '재설정 통합 테스트', signup_code: env.DEV_SIGNUP_CODE }]);
    await db.query(`insert into auth.identities (id,user_id,provider_id,provider,identity_data,last_sign_in_at,created_at,updated_at)
      values (gen_random_uuid(),$1,$1::uuid::text,'email',$2,now(),now(),now())`,
      [id,{ sub:id, email, email_verified:true }]);
    await db.query("update public.profiles set status='active' where id=$1", [id]);
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
}

try {
  assertOk(await admin.auth.signInWithPassword({ email: 'admin@planningtool.test', password: env.DEV_SEED_PASSWORD }), '개발 관리자 로그인');
  db = await openRemotePg(env);
  await prepare();
  assertOk(await target.auth.signInWithPassword({ email, password: original }), '기존 8자 비밀번호 로그인');
  await target.auth.signOut({ scope: 'local' });
  const reset = await admin.functions.invoke('admin-reset-password', { body: { user_id: id, reason: '개발 재설정 통합 테스트' } });
  assertOk(reset, 'Edge 재설정');
  assert.equal(typeof reset.data?.temp_password, 'string', '재설정 후 일회성 응답');
  assert.ok((await target.auth.signInWithPassword({ email, password: original })).error, '이전 비밀번호 로그인 거부');
  assertOk(await target.auth.signInWithPassword({ email, password: reset.data.temp_password }), '임시 비밀번호 로그인');
  assert.equal((await target.rpc('get_my_profile')).data?.[0]?.must_change_password, true);
  assert.equal((await target.rpc('clear_must_change_password')).error?.code, 'PT422', '변경 없이 해제할 수 없다');
  assertOk(await target.auth.updateUser({ password: replacement }), '본인 비밀번호 변경');
  assertOk(await target.rpc('clear_must_change_password'), '교체 상태 해제');
  assert.equal((await target.rpc('get_my_profile')).data?.[0]?.must_change_password, false);
  console.log('원격 재설정 통합 통과: 기존 8자 계정, 임시 비밀번호, 조기 해제 거부, Auth 교체 및 해제.');
} catch (error) {
  console.error(error.code ?? error.message);
  process.exitCode = 1;
} finally {
  await target.auth.signOut({ scope: 'local' }).catch(() => {});
  await admin.auth.signOut({ scope: 'local' }).catch(() => {});
  if (db) {
    try {
      await db.query("update public.profiles set status='disabled' where id=$1", [id]);
      await db.query("update auth.users set banned_until='infinity'::timestamptz where id=$1", [id]);
    } finally { await db.end(); }
  }
}
