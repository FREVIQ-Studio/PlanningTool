import { describe, expect, it } from 'vitest';
import { findBridgeSecrets, findSecrets } from './lib/secrets.mjs';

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

it('브리지 소스의 관리자 자격 증명 참조와 레거시 JWT를 값 없이 보고한다', () => {
  expect(findBridgeSecrets('service_role SUPABASE_DB_URL sb_secret_')).toEqual([0, 13, 29].map((index) =>
    ({ index, kind: 'AI 브리지 관리자 자격 증명' })));
  expect(findBridgeSecrets(jwt({ role: 'service_role' }))).toEqual([{ index: 0, kind: 'service_role JWT' }]);
  expect(findBridgeSecrets('https://project.example.test sb_publishable_fixture')).toEqual([]);
});
