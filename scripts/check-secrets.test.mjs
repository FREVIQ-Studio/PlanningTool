import { describe, expect, it } from 'vitest';
import { findCliSecrets, findSecrets } from './lib/secrets.mjs';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${b64(payload)}.c2lnbmF0dXJlc2lnbmF0dXJl`;

describe('findSecrets', () => {
  it('sb_secret 키를 찾는다', () => {
    expect(findSecrets('KEY=sb_secret_abcdefghijklmnop1234')).toHaveLength(1);
  });
  it('service_role JWT를 찾는다', () => {
    expect(findSecrets(`x="${jwt({ iss: 'supabase', role: 'service_role' })}"`)).toEqual([{ kind: 'service_role JWT', index: 3 }]);
  });
  it('publishable 키·anon JWT·URL은 통과', () => {
    expect(findSecrets('sb_publishable_abcdefghijklmnop1234')).toEqual([]);
    expect(findSecrets(jwt({ iss: 'supabase', role: 'anon' }))).toEqual([]);
    expect(findSecrets('https://abcd.supabase.co')).toEqual([]);
  });
});

it('CLI 소스의 관리자 자격 증명 참조와 실제 키 값을 값 없이 보고한다', () => {
  expect(findCliSecrets('service_role SUPABASE_DB_URL SERVICE_ROLE_KEY')).toEqual([0, 13, 29].map((index) =>
    ({ index, kind: 'CLI 관리자 자격 증명' })));
  expect(findCliSecrets(jwt({ role: 'service_role' }))).toEqual([{ index: 0, kind: 'service_role JWT' }]);
  expect(findCliSecrets('sb_secret_abcdefghijklmnop')).toEqual([{ index: 0, kind: 'sb_secret 키' }]);
  // 출력 가림 정규식의 접두어는 값이 아니다
  expect(findCliSecrets('const SB = /\\bsb_secret_[A-Za-z0-9_-]+/g;')).toEqual([]);
  expect(findCliSecrets('https://project.example.test sb_publishable_fixture')).toEqual([]);
});
