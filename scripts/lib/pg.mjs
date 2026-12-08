import { readFileSync } from 'node:fs';
import pg from 'pg';

export function remotePgOptions(env, variable = 'SUPABASE_DB_URL') {
  if (!env[variable]) throw new Error(`${variable}가 없습니다.`);
  let url;
  try { url = new URL(env[variable]); } catch { throw new Error(`${variable}의 PostgreSQL URL을 확인하세요.`); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('PostgreSQL URL이 필요합니다.');
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:ssl|uselibpqcompat$)/i.test(key)) url.searchParams.delete(key);
  }
  const certificate = env.SUPABASE_DB_CA;
  let ca;
  if (certificate) {
    try { ca = certificate.includes('-----BEGIN CERTIFICATE-----') ? certificate.replaceAll('\\n', '\n') : readFileSync(certificate, 'utf8'); }
    catch { throw new Error('SUPABASE_DB_CA의 인증서 파일을 읽을 수 없습니다.'); }
  }
  return { connectionString: url.toString(), ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } };
}

export async function openRemotePg(env, variable = 'SUPABASE_DB_URL', options = {}) {
  const client = new pg.Client({ ...options, ...remotePgOptions(env, variable) });
  try { await client.connect(); }
  catch (error) {
    if (/CERT|TLS|SELF_SIGNED|VERIFY/i.test(`${error.code} ${error.message}`)) {
      throw new Error('DB TLS 검증 실패. Supabase 대시보드 Database → SSL에서 CA 인증서를 받아 SUPABASE_DB_CA를 설정하세요.');
    }
    throw new Error(`원격 DB 연결 실패 (${error.code ?? 'UNKNOWN'}).`);
  }
  return client;
}
