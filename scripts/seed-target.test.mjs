import { describe, expect, it } from 'vitest';
import { isLocalUrl, seedTargetError } from './lib/seed-target.mjs';

describe('seed:dev 대상 제한', () => {
  it('로컬 주소만 로컬로 본다', () => {
    expect(isLocalUrl('postgresql://postgres:postgres@127.0.0.1:54322/postgres')).toBe(true);
    expect(isLocalUrl('http://localhost:54321')).toBe(true);
    expect(isLocalUrl('postgresql://u:p@[::1]:54322/postgres')).toBe(true);
    expect(isLocalUrl('postgresql://postgres.abc:pw@aws-0-ap-northeast-2.pooler.supabase.com:5432/postgres')).toBe(false);
    expect(isLocalUrl('https://abcdefgh.supabase.co')).toBe(false);
    expect(isLocalUrl('http://127.0.0.1.evil.example')).toBe(false);
    expect(isLocalUrl('not a url')).toBe(false);
  });
  it('원격 DB나 원격 API를 가리키면 거부한다', () => {
    const local = { SUPABASE_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', VITE_SUPABASE_URL: 'http://127.0.0.1:54321' };
    expect(seedTargetError(local)).toBeNull();
    expect(seedTargetError({ ...local, SUPABASE_DB_URL: 'postgresql://x:y@db.abc.supabase.co:5432/postgres' })).toMatch(/SUPABASE_DB_URL.*로컬/);
    expect(seedTargetError({ ...local, VITE_SUPABASE_URL: 'https://abc.supabase.co' })).toMatch(/VITE_SUPABASE_URL.*로컬/);
    expect(seedTargetError({ VITE_SUPABASE_URL: 'http://127.0.0.1:54321' })).toMatch(/비어/);
  });
  it('거부 메시지에 접속 문자열이 들어가지 않는다', () => {
    const msg = seedTargetError({ SUPABASE_DB_URL: 'postgresql://user:SECRETPW@db.abc.supabase.co:5432/postgres', VITE_SUPABASE_URL: 'http://127.0.0.1:54321' });
    expect(msg).not.toContain('SECRETPW');
    expect(msg).not.toContain('supabase.co');
  });
});
