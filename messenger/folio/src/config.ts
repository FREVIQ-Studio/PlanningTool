// FolioServer 설정 (docs/design/folio-server-design.md 3, 4). 공개 값만 둔다.
// 비밀(JWT 비밀, DB 비밀번호가 든 접속 주소)은 파일 경로만 두고 값은 그 파일에서 읽는다.
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

export const FolioConfigSchema = z.object({
  listen: z.object({ host: z.string().default('127.0.0.1'), port: z.number().int().min(0).max(65535).default(8090) })
    .default({ host: '127.0.0.1', port: 8090 }),
  /** 앱이 쓰는 공개 키(anon JWT). 모든 요청의 apikey 헤더가 이 값이어야 한다 */
  anon_key: z.string().min(20),
  /** HS256 JWT 비밀 파일(PostgREST jwt-secret과 같은 값). 32바이트 이상 */
  jwt_secret_file: z.string().min(1),
  /** FolioServer DB 접속(folio_server 역할) 주소가 든 파일 */
  db_url_file: z.string().min(1),
  /** PostgREST 주소(127.0.0.1) */
  postgrest_url: z.string().url().default('http://127.0.0.1:3000'),
  /** 토큰 발급자(iss). 앱에는 의미 없다 */
  issuer: z.string().default('folio'),
  auth: z.object({
    access_ttl_s: z.number().int().min(60).max(24 * 3600).default(3600),
    /** 갱신 토큰 재사용 허용 시간(동시 요청 대비, GoTrue 기본 10초) */
    refresh_reuse_s: z.number().int().min(0).max(60).default(10),
    /** 세션 최대 수명(일). 지나면 다시 로그인 */
    session_max_days: z.number().int().min(1).max(365).default(90),
    password_min: z.number().int().min(6).max(72).default(8),
    magiclink_ttl_s: z.number().int().min(60).max(3600).default(600),
  }).default({} as never),
  /** 허용 Origin(앱 WebView, 개발 서버) */
  cors_origins: z.array(z.string()).default(['http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost', 'http://localhost:1420']),
  log_dir: z.string().nullable().default(null),
});
export type FolioConfig = z.infer<typeof FolioConfigSchema>;

export interface FolioSecrets {
  jwtSecret: Uint8Array;
  dbUrl: string;
}

export function readSecrets(cfg: FolioConfig, base = process.cwd()): FolioSecrets {
  const at = (p: string) => (isAbsolute(p) ? p : resolve(base, p));
  const jwt = readFileSync(at(cfg.jwt_secret_file), 'utf8').trim();
  if (jwt.length < 32) throw new Error('JWT 비밀이 너무 짧습니다(32자 이상).');
  const dbUrl = readFileSync(at(cfg.db_url_file), 'utf8').trim();
  return { jwtSecret: new TextEncoder().encode(jwt), dbUrl };
}

export function loadFolioConfig(path: string): { cfg: FolioConfig; base: string } {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  return { cfg: FolioConfigSchema.parse(raw), base: dirname(resolve(path)) };
}
