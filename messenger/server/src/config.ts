// 서버 설정 (설계 3.4 config\config.json, 5.3 키, 5.4 재확인 기한, 6.6·11.3 한도).
// 모두 공개 값이다. 프록시 비밀은 파일 경로만 둔다(값은 config\proxy-secret).
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { Kid } from '@folio/messenger-protocol';

const PublicKey = z.object({
  kid: Kid,
  /** Ed25519 공개 키: raw 32바이트의 base64/base64url, SPKI DER base64, 또는 SPKI PEM */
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
  /** 음성(LiveKit, selfhost-voice-design 4장). null이면 음성 채널 입장이 voice_unavailable */
  voice: z
    .object({
      /** LiveKit 서버 API 주소(서버 PC 안, 공유기로 열지 않는다) */
      livekit_url: z.string().regex(/^https?:\/\/[^/?#]+\/?$/).default('http://127.0.0.1:7880'),
      api_key: z.string().min(3).max(64).regex(/^[A-Za-z0-9_-]+$/),
      /** API 비밀 파일(32자 이상). 메신저 서비스 계정만 읽는다 */
      api_secret_file: z.string().min(1),
      /** 입장 토큰 유효 시간(초). 입장에만 쓴다 */
      token_ttl_s: z.number().int().min(60).max(3600).default(600),
    })
    .nullable()
    .default(null),

  // ── 백업 서비스(설계 12.5). 설치(messenger/installer)가 쓴다. 서버 프로세스는 읽지 않는다 ──
  backup: z
    .object({
      /** 매일 백업을 암호화할 age 공개 키(age1…). 개인 키는 클라우드 폴더의 recovery-key.age에 오너 암호로 잠겨 있다 */
      public_key: z.string().regex(/^age1[02-9ac-hj-np-z]{58}$/).nullable().default(null),
      /** 매일 백업 시각(현지 시각 HH:MM) */
      daily_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('03:30'),
      /** 로컬 스냅샷 보관 개수(메신저 서비스의 매시간 스냅샷) */
      local_keep: z.number().int().min(1).max(200).optional(),
      /** 클라우드 DB 스냅샷 보관: 최근 N개 + 월별 M개 */
      keep_daily: z.number().int().min(1).max(365).default(30),
      keep_monthly: z.number().int().min(0).max(120).default(12),
    })
    .default({ public_key: null, daily_at: '03:30', keep_daily: 30, keep_monthly: 12 }),
  /** 클라우드 동기화 폴더. 백업은 <cloud_dir>\FolioMessenger\ 아래에 쓴다 */
  cloud_dir: z.string().nullable().default(null),
  /** Caddy 데이터 폴더(사설 CA: pki\authorities\local\) */
  caddy_data_dir: z.string().nullable().default(null),
  /** 백업 서비스 로그 폴더. 없으면 <log 폴더>\..\backup */
  backup_log_dir: z.string().nullable().default(null),
  /** Folio 서버(docs/design/folio-server-design.md 6.1): 있으면 백업에 Folio DB·첨부·설정을 함께 담는다 */
  folio: z.object({
    /** PostgreSQL bin 폴더(pg_dump) */
    pg_bin: z.string().min(1),
    /** 백업 역할(folio_backup) 접속 주소가 든 파일. 백업 서비스만 읽는다 */
    backup_db_url_file: z.string().min(1),
    storage_dir: z.string().min(1),
    config_dir: z.string().min(1),
  }).nullable().default(null),
});
// 모르는 키는 무시한다(설치 스크립트가 쓰는 public_ip·ticket·schema 같은 키). 키 뜻을 바꿀 때는 설치 쪽 schema를 올린다.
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
    backupStaging: string;
    logs: string;
    instanceLock: string;
    /** 설치 스크립트가 "지금 백업" 요청으로 두는 파일 */
    runNow: string;
    /** 서버가 30초마다 쓰는 상태(messenger.bat status) */
    status: string;
    /** <cloud_dir>\FolioMessenger 또는 null */
    cloudRoot: string | null;
    caddyData: string | null;
    backupLogs: string;
  };
  proxySecret: string | null;
  /** LiveKit API 비밀(voice가 있을 때) */
  voiceSecret: string | null;
}

export function resolvePaths(cfg: Config, baseDir = process.cwd()): ResolvedConfig['paths'] {
  const abs = (p: string) => (isAbsolute(p) ? p : resolve(baseDir, p));
  const data = abs(cfg.data_dir);
  const logs = cfg.log_dir ? abs(cfg.log_dir) : join(data, 'logs');
  return {
    data,
    db: join(data, 'db', 'messenger.db'),
    files: join(data, 'files'),
    tmp: join(data, 'tmp'),
    backupsLocal: join(data, 'backups', 'local'),
    /** 백업 서비스가 매일 백업 동안 두는 잠금. 있으면 야간 파일 정리를 하지 않는다(설계 12.5 1단계) */
    backupLock: join(data, 'backups', 'backup.lock'),
    lastBackup: join(data, 'backups', 'last_backup.json'),
    /** 백업 서비스의 작업 폴더(스냅샷 사본). 설치가 만들고 메신저 계정은 읽지 못한다 */
    backupStaging: join(data, 'backups', 'staging'),
    logs,
    instanceLock: join(data, 'messenger.lock'),
    runNow: join(data, 'backups', 'run-now.json'),
    status: join(data, 'run', 'status.json'),
    cloudRoot: cfg.cloud_dir ? join(abs(cfg.cloud_dir), 'FolioMessenger') : null,
    caddyData: cfg.caddy_data_dir ? abs(cfg.caddy_data_dir) : null,
    backupLogs: cfg.backup_log_dir ? abs(cfg.backup_log_dir) : join(logs, '..', 'backup'),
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
  let voiceSecret: string | null = null;
  if (cfg.voice) {
    const p = isAbsolute(cfg.voice.api_secret_file) ? cfg.voice.api_secret_file : resolve(baseDir, cfg.voice.api_secret_file);
    voiceSecret = readSecret(p).trim();
    if (voiceSecret.length < 32) throw new Error('음성 API 비밀이 너무 짧습니다(32자 이상).');
  }
  return { ...cfg, paths: resolvePaths(cfg, baseDir), proxySecret, voiceSecret };
}

/** config.json을 읽는다. 상대 경로는 설정 파일 위치 기준이다.
 *  proxySecret: false는 프록시 비밀이 필요 없는 하위 명령용이다(백업 서비스 계정은 그 파일을 읽을 권한이 없다, 설치 3단계).
 *  그때 proxySecret은 null이고, 이 값으로 serve를 띄우지 않는다 */
export function loadConfigFile(path: string, opts: { proxySecret?: boolean } = {}): ResolvedConfig {
  const raw = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
  if (opts.proxySecret === false) {
    const cfg = ConfigSchema.parse(raw);
    return { ...cfg, paths: resolvePaths(cfg, dirname(resolve(path))), proxySecret: null, voiceSecret: null };
  }
  return resolveConfig(raw, dirname(resolve(path)));
}
