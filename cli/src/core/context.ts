// 명령 실행 문맥: 프로필·API·쓰기 경로(읽기 전용, dry-run, 확인, 속도 제한, 영수증, 감사)
import { createInterface } from 'node:readline/promises';
import { Api } from './api';
import { getProfile, type Profile } from './config';
import { bundledServer } from './build';
import { PtError } from './errors';
import { RequestIds, inputHash, sha256 } from './ids';
import { audit, WriteLimiter } from './local';
import { accessToken } from './session';
import type { Cmd } from '../registry/types';

export interface Globals {
  profile: string;
  format: 'json' | 'table' | 'md';
  fields?: string[];
  dryRun: boolean;
  yes: boolean;
  reason?: string;
  requestId?: string;
  readOnly: boolean;
  agent?: string | null;
  quiet: boolean;
  maxWrites: number;
  via: 'cli' | 'mcp';
  confirmed?: boolean;          // MCP confirm: true
  interactive: boolean;         // 사람에게 물을 수 있는가(TTY)
}

export class DryRunStop {
  constructor(readonly plan: unknown[]) {}
}
export class DuplicateStop {
  constructor(readonly details: Record<string, unknown>, readonly step: number) {}
}

export interface Me { id: string; display_name: string; role: string; discipline: string | null; status: string; must_change_password: boolean; is_ai?: boolean }

export class Ctx {
  readonly ids: RequestIds;
  readonly limiter: WriteLimiter;
  readonly warnings: string[] = [];
  readonly plan: unknown[] = [];
  private _api?: Api;
  private _me?: Me;
  private confirmedOnce = false;
  secrets: string[] = [];
  userId: string | null = null;
  lastRequestId: string | null = null;

  constructor(readonly g: Globals, readonly cmd: Cmd) {
    this.ids = new RequestIds(g.requestId);
    this.limiter = new WriteLimiter(g.maxWrites);
  }

  get profile(): Profile {
    const p = getProfile(this.g.profile);
    if (!p) {
      if (bundledServer()) {
        const flag = this.g.profile === 'default' ? '' : ` --profile ${this.g.profile}`;
        throw new PtError('AUTH', `프로필 '${this.g.profile}'이(가) 없습니다. 터미널에서 pt auth login${flag}으로 먼저 로그인하세요.`, {
          next: [{ command: 'auth.login', args: { profile: this.g.profile }, cli: `pt auth login${flag}` }],
        });
      }
      throw new PtError('AUTH', `프로필 '${this.g.profile}'이(가) 없습니다. pt auth login --url <서버> --key <publishable 키>로 먼저 로그인하세요.`, {
        next: [{ command: 'auth.login', args: { profile: this.g.profile }, cli: `pt auth login --profile ${this.g.profile} --url https://<ref>.supabase.co --key sb_publishable_…` }],
      });
    }
    return p;
  }

  get readOnly(): boolean {
    return this.g.readOnly || process.env.PT_READONLY === '1' || !!getProfile(this.g.profile)?.read_only;
  }

  get api(): Api {
    if (!this._api) {
      const p = this.profile;
      this._api = new Api({
        url: p.url, key: p.key, via: this.g.via, agent: this.g.agent,
        token: async (force) => {
          const t = await accessToken(this.g.profile, force);
          this.userId = t.userId;
          for (const s of t.secrets) if (!this.secrets.includes(s)) this.secrets.push(s);
          return t.token;
        },
      });
    }
    return this._api;
  }

  async me(): Promise<Me> {
    if (!this._me) {
      const rows = await this.api.rpc<Me[]>('get_my_profile');
      const me = Array.isArray(rows) ? rows[0] : rows as unknown as Me;
      if (!me) throw new PtError('AUTH', '프로필을 찾을 수 없습니다. 승인된 계정인지 확인하세요.');
      this._me = { ...me, is_ai: me.role === 'ai_drafter' };
    }
    return this._me;
  }

  warn(msg: string) { if (!this.warnings.includes(msg)) this.warnings.push(msg); }

  // D·A 확인(TTY 질문 또는 --yes·MCP confirm). 메신저 쓰기도 쓴다.
  async confirm(summary: string): Promise<void> {
    if (this.g.yes || this.g.confirmed || this.confirmedOnce) return;
    if (!this.g.interactive) {
      throw new PtError('CONFIRM_REQUIRED', `위험 등급 ${this.cmd.risk} 명령입니다. 확인했다면 --yes를 붙이세요.`, { details: { summary } });
    }
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = await rl.question(`\n${summary}\n계속할까요? [y/N] `);
      if (!/^y(es)?$/i.test(answer.trim())) throw new PtError('CONFIRM_REQUIRED', '취소했습니다.', { outcome: 'not_applied' });
      this.confirmedOnce = true;
    } finally { rl.close(); }
  }

  // 모든 쓰기 RPC는 여기를 거친다. receipt=false는 멱등이 아닌 보조 호출(임대·열람 기록)에만 쓴다.
  async write<T = unknown>(fn: string, args: Record<string, unknown>, opt: { summary?: string; receipt?: boolean; target?: unknown } = {}): Promise<T> {
    if (this.readOnly) throw new PtError('FORBIDDEN', '읽기 전용 모드입니다(--read-only, PT_READONLY, 프로필 read_only).', { reason: 'read_only' });
    const step = this.ids.used;
    const requestId = opt.receipt === false ? null : this.ids.next();
    const hash = inputHash(fn, args);
    if (this.g.dryRun) {
      this.plan.push({ rpc: fn, args: summarizeArgs(args), request_id: requestId });
      throw new DryRunStop(this.plan);
    }
    if (this.cmd.risk === 'D' || this.cmd.risk === 'A') {
      await this.confirm(opt.summary ?? `${this.cmd.name}: ${fn}(${JSON.stringify(summarizeArgs(args))})`);
    }
    await this.limiter.take();
    this.lastRequestId = requestId;
    try {
      const r = await this.api.rpc<T>(fn, args, requestId ? { requestId, inputHash: hash } : undefined);
      audit({ profile: this.g.profile, command: this.cmd.name, rpc: fn, target: opt.target, request_id: requestId ?? '-', result: 'ok' });
      return r;
    } catch (e) {
      if (e instanceof PtError && e.code === 'CONFLICT' && e.reason === 'duplicate_request') {
        audit({ profile: this.g.profile, command: this.cmd.name, rpc: fn, target: opt.target, request_id: requestId ?? '-', result: 'duplicate' });
        throw new DuplicateStop(e.details ?? {}, step);
      }
      audit({ profile: this.g.profile, command: this.cmd.name, rpc: fn, target: opt.target, request_id: requestId ?? '-', result: e instanceof PtError ? e.code : 'error' });
      throw e;
    }
  }

  // Storage 업로드도 쓰기다(읽기 전용·dry-run·속도 제한)
  async upload(path: string, bytes: Uint8Array, mime: string): Promise<'created' | 'exists'> {
    if (this.readOnly) throw new PtError('FORBIDDEN', '읽기 전용 모드입니다.', { reason: 'read_only' });
    if (this.g.dryRun) {
      this.plan.push({ storage_upload: path, bytes: bytes.length, sha256: sha256(bytes).slice(0, 16) });
      throw new DryRunStop(this.plan);
    }
    await this.limiter.take();
    return this.api.upload(path, bytes, mime);
  }

  // dry-run: 첫 쓰기 전까지의 계획만 낸다
  dryPlan(entry: unknown) {
    if (this.g.dryRun) this.plan.push(entry);
  }
}

// 본문은 바이트 수·해시로 줄인다
export function summarizeArgs(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.length > 200 ? { bytes: Buffer.byteLength(v), sha256: sha256(v).slice(0, 16) } : v;
  if (Array.isArray(v)) return v.length > 50 ? { items: v.length } : v.map((x) => summarizeArgs(x, depth + 1));
  if (v && typeof v === 'object' && depth < 4) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'lease_token' ? '[가림]' : summarizeArgs(x, depth + 1)]));
  }
  return v;
}
