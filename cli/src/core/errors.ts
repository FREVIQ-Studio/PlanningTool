// 오류 분류·종료 코드 (docs/DESIGN-ai-cli.md 4.3·4.4)

export const EXIT = {
  OK: 0, INTERNAL: 1, USAGE: 2, AUTH: 3, FORBIDDEN: 4, NOT_FOUND: 5, CONFLICT: 6,
  LIMIT: 7, INVALID: 8, CONFIRM_REQUIRED: 9, NETWORK: 10, UNSUPPORTED: 11,
} as const;
export type ErrorCode = keyof typeof EXIT | 'AMBIGUOUS' | 'REQUEST_ID_REUSED';

export interface NextStep { command: string; args: Record<string, unknown>; cli: string }
export type Outcome = 'not_applied' | 'unknown' | 'applied';

export interface PtErrorInit {
  server_code?: string;
  reason?: string;
  details?: Record<string, unknown>;
  outcome?: Outcome;
  next?: NextStep[];
  status?: number;
}

export class PtError extends Error {
  readonly code: ErrorCode;
  server_code?: string;
  reason?: string;
  details?: Record<string, unknown>;
  outcome?: Outcome;
  next?: NextStep[];
  status?: number;
  constructor(code: ErrorCode, message: string, init: PtErrorInit = {}) {
    super(message);
    this.code = code;
    Object.assign(this, init);
  }
}

export function exitCode(code: ErrorCode): number {
  if (code === 'AMBIGUOUS') return EXIT.USAGE;
  if (code === 'REQUEST_ID_REUSED') return EXIT.CONFLICT;
  return EXIT[code];
}

// 보기용 CLI 문자열: 값에 공백·따옴표가 있으면 큰따옴표로 감싼다
export function quoteArg(v: string): string {
  return /^[\w.@:/=+-]+$/u.test(v) ? v : `"${v.replace(/(["\\$`])/g, '\\$1')}"`;
}

export function nextStep(command: string, args: Record<string, unknown>, positional: string[] = []): NextStep {
  const parts = ['pt', ...command.split('.')];
  for (const key of positional) if (args[key] !== undefined) parts.push(quoteArg(String(args[key])));
  for (const [k, v] of Object.entries(args)) {
    if (positional.includes(k) || v === undefined || v === false) continue;
    const flag = `--${k.replace(/_/g, '-')}`;
    parts.push(v === true ? flag : `${flag} ${quoteArg(String(v))}`);
  }
  return { command, args, cli: parts.join(' ') };
}

// PostgREST는 details가 JSON 문자열, 메신저 서버는 객체다(docs/design/messenger-design.md 7.1, 10.1). 둘 다 읽는다.
export function parseDetail(d: unknown): Record<string, unknown> | undefined {
  if (d && typeof d === 'object' && !Array.isArray(d)) return d as Record<string, unknown>;
  if (typeof d !== 'string' || !d) return undefined;
  try {
    const v = JSON.parse(d);
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

// PostgREST 오류 → PtError
export function fromServer(body: { code?: string; message?: string; details?: unknown; hint?: unknown } | null, status: number): PtError {
  const sc = body?.code ?? `HTTP${status}`;
  const details = parseDetail(body?.details);
  const reason = typeof details?.reason === 'string' ? details.reason : undefined;
  const message = body?.message || `서버 오류(${status})`;
  const init = { server_code: sc, reason, details, outcome: 'not_applied' as const, status };
  switch (sc) {
    case 'PT401': return new PtError('AUTH', message, init);
    case 'PT403': case '42501': return new PtError('FORBIDDEN', sc === '42501' ? '권한이 없습니다.' : message, init);
    case 'PT404': return new PtError('NOT_FOUND', message, init);
    case 'PT409':
      if (reason === 'request_id_reused') return new PtError('REQUEST_ID_REUSED', message, init);
      return new PtError('CONFLICT', message, init);
    case 'PT429': return new PtError('LIMIT', message, { ...init, reason: reason ?? 'rate' });
    case 'PT507': return new PtError('LIMIT', message, { ...init, reason: reason ?? 'storage' });
    case 'PT422': case '22P02': case '23514': case '22023': case '23502': return new PtError('INVALID', message, init);
    case 'PT426': case 'PGRST202': case 'PGRST205': return new PtError('UNSUPPORTED', sc !== 'PT426' ? '서버에 이 기능이 없습니다. 서버 업데이트가 필요합니다.' : message, init);
    case 'PGRST301': case 'PGRST302': return new PtError('AUTH', '로그인이 만료되었습니다. pt auth login으로 다시 로그인하세요.', init);
    case 'PGRST116': return new PtError('NOT_FOUND', '대상을 찾을 수 없습니다.', init);
    case '23505': return new PtError('CONFLICT', message, init);
  }
  if (status === 401) return new PtError('AUTH', '로그인이 필요합니다. pt auth login을 실행하세요.', init);
  if (status === 403) return new PtError('FORBIDDEN', message, init);
  if (status === 404) return new PtError('NOT_FOUND', message, init);
  return new PtError('INTERNAL', message, init);
}

export function usage(message: string, details?: Record<string, unknown>): PtError {
  return new PtError('USAGE', message, { details });
}
export function invalid(message: string, details?: Record<string, unknown>): PtError {
  return new PtError('INVALID', message, { details });
}
