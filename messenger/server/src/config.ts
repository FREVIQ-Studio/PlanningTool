// 서버 설정 (설계 3.4 config\config.json, 5.3 키, 5.4 재확인 기한, 6.6·11.3 한도).
// 모두 공개 값이다. 프록시 비밀은 파일 경로만 둔다(값은 config\proxy-secret).
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { Kid } from '@folio/messenger-protocol';

const PublicKey = z.object({
  kid: Kid,
  /** Ed25519 공개 키: raw 32바이트의 base64/base64url, 또는 SPKI PEM */
  key: z.string().min(40).max(2048),
});

export const ConfigSchema = z.object({
  listen: z.object({ host: z.string().default('127.0.0.1'), port: z.number().int().min(0).max(65535).default(8787) }).default({ host: '127.0.0.1', port: 8787 }),
  /** 데이터 폴더(db\, files\, tmp\, backups\, logs\ 아래). 공백·한글 가능 */
  data_dir: z.string().min(1),
  /** 로그 폴더. 없으면 <data_dir>\logs */
  log_dir: z.string().nullable().default(null),
  workspace_name: z.string().min(1).max(40).default('Folio'),
  /** 티켓·명부의 aud와 같아야 한다(설계 5.3) */
  aud: z.string().min(1).max(128),
  /** 키 교체 때 둘까지 */
  ticket_public_keys: z.array(PublicKey).min(1).max(2),
  /** 프록시 비밀 파일. null이면 검사하지 않는다(개발·시험 전용, 설치는 항상 둔다) */
  proxy_secret_file: z.string().nullable(),
  /** 사람 재확인 기한(시간). 2~4 (설계 5.4, O-4) */
  reverify_hours: z.number().min(2).max(4).default(2),
  min_client_version: z.object({ app: z.string().default('0.0.0'), pt: z.string().default('0.0.0') }).default({ app: '0.0.0', pt: '0.0.0' }),
  limits: z
    .object({
      files_total_bytes: z.number().int().positive().default(50 * 1024 ** 3),
      upload_daily_bytes_human: z.number().int().positive().default(500 * 1024 ** 2),
      upload_daily_bytes_ai: z.number().int().positive().default(50 * 1024 ** 2),
      disk_min_free_upload_bytes: z.number().int().nonnegative().default(10 * 1024 ** 3),
      disk_min_free_write_bytes: z.number().int().nonnegative().default(2 * 1024 ** 3),
      unauth_body_bytes: z.number().int().positive().default(16 * 1024),
      authed_json_body_bytes: z.number().int().positive().default(512 * 1024),
    })
    .default({} as never),
  /** 매시간 로컬 스냅샷(설계 12.5). 시험에서는 끈다 */
  hourly_snapshot: z.boolean().default(true),
  snapshot_keep: z.number().int().min(1).max(200).default(24),
  /** 야간 정리 시각(현지 시, 0~23) */
  cleanup_hour: z.number().int().min(0).max(23).default(4),
  log_console: z.boolean().default(true),
});
export type Config = z.infer<typeof ConfigSchema>;

export interface ResolvedConfig extends Config {
  paths: {
    data: string;
    db: string;
    files: string;
    tmp: string;
    backupsLocal: string;
    backupLock: string;
    lastBackup: string;
    logs: string;
    instanceLock: string;
  };
  proxySecret: string | null;
}

export function resolvePaths(cfg: Config, baseDir = process.cwd()): ResolvedConfig['paths'] {
  const data = isAbsolute(cfg.data_dir) ? cfg.data_dir : resolve(baseDir, cfg.data_dir);
  return {
    data,
    db: join(data, 'db', 'messenger.db'),
    files: join(data, 'files'),
    tmp: join(data, 'tmp'),
    backupsLocal: join(data, 'backups', 'local'),
    /** 백업 서비스가 매일 백업 동안 두는 잠금. 있으면 야간 파일 정리를 하지 않는다(설계 12.5 1단계) */
    backupLock: join(data, 'backups', 'backup.lock'),
    lastBackup: join(data, 'backups', 'last_backup.json'),
    logs: cfg.log_dir ? (isAbsolute(cfg.log_dir) ? cfg.log_dir : resolve(baseDir, cfg.log_dir)) : join(data, 'logs'),
    instanceLock: join(data, 'messenger.lock'),
  };
}

export function resolveConfig(raw: unknown, baseDir = process.cwd(), readSecret = (p: string) => readFileSync(p, 'utf8')): ResolvedConfig {
  const cfg = ConfigSchema.parse(raw);
  let proxySecret: string | null = null;
  if (cfg.proxy_secret_file) {
    const p = isAbsolute(cfg.proxy_secret_file) ? cfg.proxy_secret_file : resolve(baseDir, cfg.proxy_secret_file);
    proxySecret = readSecret(p).trim();
    if (proxySecret.length < 16) throw new Error('프록시 비밀이 너무 짧습니다(16자 이상).');
  }
  return { ...cfg, paths: resolvePaths(cfg, baseDir), proxySecret };
}

/** config.json을 읽는다. 상대 경로는 설정 파일 위치 기준이다 */
export function loadConfigFile(path: string): ResolvedConfig {
  const raw = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
  return resolveConfig(raw, dirname(resolve(path)));
}
