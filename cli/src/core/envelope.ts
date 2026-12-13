// 출력 봉투 pt.v1 (docs/DESIGN-ai-cli.md 4.3). 불변식: exit 0 ⇔ ok: true
import { PtError, exitCode } from './errors';

export const CLI_VERSION = '0.10.0';

export interface Meta {
  request_id: string | null;
  duration_ms: number;
  cli_version: string;
  server: string | null;
  profile: string | null;
}

export interface Envelope {
  schema: 'pt.v1';
  ok: boolean;
  command: string;
  data?: unknown;
  page?: { next_cursor: string | null; limit: number };
  warnings?: string[];
  untrusted_content?: boolean;
  error?: Record<string, unknown>;
  meta: Meta;
}

const SECRET_KEYS = /^(access_token|refresh_token|token_hash|password|temp_password|signup_code|code_verifier|apikey|authorization|lease_token|session_token|ticket)$/i;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const SB_SECRET = /\bsb_secret_[A-Za-z0-9_-]+/g;
// 메신저 세션 토큰 (docs/design/messenger-design.md 5.4, 10.1)
const FM_SESS = /\bfm_sess_[A-Za-z0-9_-]{8,}/g;

// 토큰·비밀은 출력 전에 가린다. lease_token은 같은 명령 안에서만 쓰고 봉투에는 싣지 않는다.
export function redact(value: unknown, secrets: string[] = [], depth = 0): unknown {
  if (depth > 40) return '[깊이 초과]';
  if (typeof value === 'string') {
    let s = value.replace(JWT, '[가림]').replace(SB_SECRET, '[가림]').replace(FM_SESS, '[가림]');
    for (const secret of secrets) if (secret && secret.length >= 8) s = s.split(secret).join('[가림]');
    return s;
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, secrets, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEYS.test(k) && (typeof v === 'string' || (k.toLowerCase() === 'ticket' && v && typeof v === 'object')) ? '[가림]' : redact(v, secrets, depth + 1);
    return out;
  }
  return value;
}

export function success(command: string, data: unknown, meta: Meta, extra: Partial<Envelope> = {}): Envelope {
  return { schema: 'pt.v1', ok: true, command, data, ...extra, meta };
}

export function failure(command: string, e: unknown, meta: Meta): { envelope: Envelope; exit: number } {
  const err = e instanceof PtError ? e : new PtError('INTERNAL', e instanceof Error ? e.message : String(e));
  const error: Record<string, unknown> = { code: err.code, message: err.message };
  if (err.server_code) error.server_code = err.server_code;
  if (err.reason) error.reason = err.reason;
  if (err.details) error.details = err.details;
  error.outcome = err.outcome ?? 'not_applied';
  if (err.next?.length) error.next = err.next;
  return { envelope: { schema: 'pt.v1', ok: false, command, error, meta }, exit: exitCode(err.code) };
}
