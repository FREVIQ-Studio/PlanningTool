// RPC 호출과 오류 변환. 쓰기는 모두 RPC(SECURITY DEFINER)로만 한다.
import { supabase } from './supabase';

export class ApiError extends Error {
  code: string;
  detail: Record<string, unknown> | null;
  constructor(message: string, code: string, detail: Record<string, unknown> | null) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

function parseDetail(d: unknown): Record<string, unknown> | null {
  if (!d || typeof d !== 'string') return null;
  try {
    const v = JSON.parse(d);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function toApiError(e: { message?: string; code?: string; details?: unknown } | null): ApiError {
  const code = e?.code ?? 'ERR';
  let msg = e?.message ?? '알 수 없는 오류';
  if (code === '42501') msg = '권한이 없습니다.';
  if (/Failed to fetch|NetworkError|fetch failed/i.test(msg)) msg = '서버에 연결할 수 없습니다. 네트워크를 확인하세요.';
  return new ApiError(msg, code, parseDetail(e?.details));
}

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw toApiError(error);
  return data as T;
}

// 읽기: 뷰·테이블 SELECT
export async function select<T>(build: (s: typeof supabase) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T> {
  const { data, error } = await build(supabase);
  if (error) throw toApiError(error as never);
  return data as T;
}
