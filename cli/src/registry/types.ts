import { z } from 'zod';
import type { Ctx } from '../core/context';

export type Risk = 'R' | 'W' | 'D' | 'A';

export interface Out {
  data: unknown;
  page?: { next_cursor: string | null; limit: number };
  warnings?: string[];
  untrusted?: boolean;
}

export interface Cmd<S extends z.ZodObject = z.ZodObject> {
  name: string;                // 'issue.list'
  summary: string;
  risk: Risk;
  cap?: string;                // AI 능력(안내용, 판정은 서버)
  human?: string;              // 사람 최소 조건(안내용)
  args: S;
  positional?: string[];
  examples?: string[];
  mcp?: false;                 // MCP 제외
  auth?: false;                // 로그인 없이 실행
  untrusted?: boolean;         // 본문·댓글·검색 결과 포함
  run: (ctx: Ctx, a: z.infer<S>) => Promise<Out>;
}

export function cmd<S extends z.ZodObject>(c: Cmd<S>): Cmd {
  return c as unknown as Cmd;
}

// 자주 쓰는 인자
export const A = {
  ref: (what: string) => z.union([z.string().min(1), z.number().int().positive()]).transform(String).describe(what),
  optRef: (what: string) => z.union([z.string().min(1), z.number().int().positive()]).transform(String).optional().describe(what),
  limit: z.coerce.number().int().min(1).max(200).default(50).describe('한 번에 받을 행 수(최대 200)'),
  cursor: z.string().optional().describe('이전 응답의 page.next_cursor'),
  all: z.boolean().optional().describe('끝까지(최대 2,000행·전송량 예산 안)'),
  reason: z.string().trim().min(2).max(500).optional().describe('사유(이력에 남음)'),
  reasonReq: z.string().trim().min(2).max(500).describe('사유(이력에 남음, 필수)'),
  text: (what: string) => z.string().describe(what),
  int: (what: string) => z.coerce.number().int().describe(what),
  optInt: (what: string) => z.coerce.number().int().optional().describe(what),
  bool: (what: string) => z.boolean().optional().describe(what),
  date: (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD').describe(what),
  optDate: (what: string) => z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD'), z.literal('none')]).optional().describe(`${what}(YYYY-MM-DD, 지우려면 none)`),
  list: (what: string) => z.union([z.array(z.string()), z.string()]).transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean)).optional().describe(what),
  sets: z.union([z.array(z.string()), z.string()]).transform((v) => (Array.isArray(v) ? v : [v])).optional().describe('필드 수정 key=value(여러 번)'),
  file: (what: string) => z.string().min(1).describe(what),
};

export function parseSets(sets: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of sets ?? []) {
    const i = s.indexOf('=');
    if (i < 1) throw new Error(`--set 형식은 key=value입니다: ${s}`);
    out[s.slice(0, i).trim()] = s.slice(i + 1);
  }
  return out;
}
