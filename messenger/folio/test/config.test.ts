// folio.json 기본값: 설치기가 만드는 설정(auth·functions 없음)에도 안쪽 기본값이 채워져야 한다.
// (이전 리허설에서 auth가 빈 객체로 남아 로그인 토큰 만료 시각을 못 정한 문제)
import { describe, expect, it } from 'vitest';
import { FolioConfigSchema } from '../src/config';

describe('Folio 설정 기본값', () => {
  it('설치기가 쓰는 최소 설정에서 auth 기본값이 채워진다', () => {
    const cfg = FolioConfigSchema.parse({ anon_key: 'x'.repeat(40), jwt_secret_file: 'jwt-secret', db_url_file: 'db.url', storage_dir: 'storage' });
    expect(cfg.auth).toEqual({ access_ttl_s: 3600, refresh_reuse_s: 10, session_max_days: 90, password_min: 8, magiclink_ttl_s: 600 });
    expect(cfg.listen).toEqual({ host: '127.0.0.1', port: 8090 });
    expect(cfg.functions.messenger_ticket).toBeNull();
  });

  it('일부만 주면 나머지는 기본값이다', () => {
    const cfg = FolioConfigSchema.parse({ anon_key: 'x'.repeat(40), jwt_secret_file: 'a', db_url_file: 'b', storage_dir: 'c', auth: { refresh_reuse_s: 0 } });
    expect(cfg.auth.access_ttl_s).toBe(3600);
    expect(cfg.auth.refresh_reuse_s).toBe(0);
  });
});
