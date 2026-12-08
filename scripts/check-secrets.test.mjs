import { describe, expect, it } from 'vitest';
import { findSecrets } from './lib/secrets.mjs';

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
