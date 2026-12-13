// 8.1 인증·설정·내 정보, 8.2 홈·대시보드·구성원
import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { MessengerEndpoint } from '../../../messenger/protocol/src/node';
import { parseShareCode, shareCode, shareText, type ShareTarget } from '../../../app/src/lib/shareCode';
import type { ServerEndpoint } from '../core/http';
import { allowLocalhost, isLocalUrl, getProfile, loadConfig, putProfile, saveConfig, validateServer, type Profile } from '../core/config';
import { CLI_VERSION } from '../core/envelope';
import { bundledServer } from '../core/build';
import { PtError, usage } from '../core/errors';
import { startPairing, openUrl } from '../core/applogin';
import { promptHidden, promptLine, readStdinLine } from '../core/prompt';
import { changePassword, loginWithPassword, loginWithTokenHash, logout } from '../core/session';
import { revCache } from '../core/local';
import { messengerLogout } from '../core/messenger';
import { egress } from '../core/usage';
import { A, cmd } from '../registry/types';
import type { Me } from '../core/context';

const loginArgs = z.object({
  url: z.string().optional().describe('서버 원본 URL(첫 로그인, 앱에 들어 있는 pt는 생략하면 앱 서버)'),
  key: z.string().optional().describe('Supabase publishable 키 또는 Folio 서버 공개 키(첫 로그인)'),
  endpoint: z.string().optional().describe('서버 PC의 Folio 서버 연결 정보 파일(endpoint.json: 주소·루트 인증서). --key와 함께'),
  password: z.boolean().optional().describe('비밀번호 로그인(앱 승인 대신)'),
  email: z.string().email().optional().describe('비밀번호 로그인 이메일'),
  password_stdin: z.boolean().optional().describe('비밀번호를 표준 입력 첫 줄에서 읽는다'),
  default: z.boolean().optional().describe('이 프로필을 기본으로'),
});

/** endpoint.json(서버 설치가 만든 공개 연결 정보)을 읽고 검사한다 */
function readEndpointFile(path: string): ServerEndpoint {
  let raw: string;
  try {
    if (statSync(path).size > 64 * 1024) throw usage('연결 정보 파일이 너무 큽니다.');
    raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  } catch (e) {
    if (e instanceof PtError) throw e;
    throw usage(`연결 정보 파일을 읽을 수 없습니다: ${path}`);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw usage('연결 정보 파일이 JSON이 아닙니다.'); }
  const r = MessengerEndpoint.safeParse(parsed);
  if (!r.success) throw usage('연결 정보 파일 형식이 틀립니다(urls: https 주소 1~2개, tls: pinned+ca_pem 또는 public).');
  return { urls: r.data.urls.map((u) => new URL(u).origin), tls: r.data.tls };
}

function bundledHost(): string | null {
  const s = bundledServer();
  try { return s ? new URL(s.url).host : null; } catch { return null; }
}

export const accountCommands = [
  cmd({
    name: 'auth.login', summary: '로그인(기본: 앱 승인, --password: 비밀번호). 비밀번호는 argv로 받지 않는다.', risk: 'R', auth: false, mcp: false,
    args: loginArgs,
    examples: ['pt auth login', 'pt auth login --url https://<ref>.supabase.co --key sb_publishable_…', 'pt auth login --endpoint endpoint.json --key <Folio 서버 공개 키>', 'pt auth login --password --profile ai --email ai@example.com --password-stdin < pw.txt'],
    async run(ctx, a) {
      const name = ctx.g.profile;
      const existing = getProfile(name);
      let p: Profile;
      if (a.endpoint) {
        // 서버 PC의 Folio 서버(설계 4.7): 주소는 연결 정보의 첫 주소, 사설 CA를 고정한다
        if (a.url) throw usage('--endpoint와 --url은 함께 쓰지 않습니다. 주소는 연결 정보에서 읽습니다.');
        if (!a.key) throw usage('--endpoint에는 --key(Folio 서버 공개 키)가 함께 필요합니다.');
        const ep = readEndpointFile(a.endpoint);
        const v = validateServer(ep.urls[0], a.key);
        p = existing && existing.url === v.url ? { ...existing, key: v.key, endpoint: ep } : { url: v.url, key: v.key, endpoint: ep };
        putProfile(name, p, !!a.default);
      } else if (a.url || a.key) {
        if (!a.url || !a.key) throw usage('처음 로그인에는 --url과 --key가 둘 다 필요합니다.');
        const v = validateServer(a.url, a.key);
        p = existing && existing.url === v.url ? { ...existing, key: v.key } : { url: v.url, key: v.key };
        putProfile(name, p, !!a.default);
      } else if (existing) {
        p = existing;
        validateServer(p.url, p.key);
        if (a.default) putProfile(name, p, true);
      } else if (bundledServer()) {
        // 앱에 들어 있는 pt.exe: 앱과 같은 서버를 기본으로 쓴다
        const s = bundledServer()!;
        const v = validateServer(s.url, s.key);
        p = { url: v.url, key: v.key, ...(s.endpoint ? { endpoint: s.endpoint } : {}) };
        putProfile(name, p, !!a.default);
      } else {
        throw usage(`프로필 '${name}'이(가) 없습니다. 처음에는 --url과 --key를 함께 주세요.`);
      }
      let method: 'password' | 'app';
      if (a.password || a.password_stdin || a.email) {
        method = 'password';
        const email = a.email ?? (ctx.g.interactive ? await promptLine('이메일: ') : undefined);
        if (!email) throw usage('비대화형 비밀번호 로그인에는 --email이 필요합니다.');
        const pw = a.password_stdin ? readStdinLine() : await promptHidden('비밀번호: ');
        await loginWithPassword(name, p, email, pw);
      } else {
        method = 'app';
        const pairingTest = process.env.PT_PAIRING_TEST === '1' && isLocalUrl(p.url);
        if (!ctx.g.interactive && !pairingTest) {
          throw new PtError('USAGE', '앱 승인 로그인은 터미널에서 실행하세요. 비대화형 실행은 --password --email … --password-stdin을 쓰세요.', {
            next: [{ command: 'auth.login', args: { password: true, password_stdin: true }, cli: 'pt auth login --password --email <이메일> --password-stdin' }],
          });
        }
        const pair = await startPairing(new URL(p.url).host);
        process.stderr.write(`\nFolio 앱에서 승인 창을 확인하세요.\n페어링 코드: ${pair.code}\n앱에 같은 코드가 보일 때만 허용하세요. (60초)\n`);
        if (pairingTest) process.stderr.write(`PT_PAIRING ${JSON.stringify({ port: pair.port, state: pair.state, code: pair.code })}\n`);
        openUrl(pair.deepLink);
        const tokenHash = await pair.wait();
        await loginWithTokenHash(name, p, tokenHash);
      }
      ctx.g.profile = name;
      const me = await ctx.me();
      const cur = getProfile(name)!;
      putProfile(name, { ...cur, kind: me.is_ai ? 'ai' : 'human', display_name: me.display_name }, false);
      if (me.must_change_password) ctx.warn('임시 비밀번호 계정입니다. 앱이나 pt me password로 비밀번호를 바꿔야 쓰기를 할 수 있습니다.');
      return { data: { profile: name, method, server: new URL(p.url).host, user_id: me.id, display_name: me.display_name, role: me.role, is_ai: me.is_ai } };
    },
  }),
  cmd({
    name: 'auth.logout', summary: '로그아웃하고 이 프로필의 토큰·캐시를 지운다.', risk: 'R', auth: false, mcp: false,
    args: z.object({}),
    async run(ctx) {
      const p = getProfile(ctx.g.profile);
      // 메신저 세션도 끝낸다(서버에 닿지 않아도 로컬 키링은 지운다, docs/design/messenger-design.md 5.5)
      const chat = p?.user_id ? await messengerLogout(ctx, p.user_id).catch(() => false) : false;
      const r = await logout(ctx.g.profile);
      if (p && r.user_id) revCache.clearUser(new URL(p.url).host, r.user_id);
      return { data: { profile: ctx.g.profile, ...r, messenger_logged_out: chat } };
    },
  }),
  cmd({
    name: 'auth.whoami', summary: '현재 로그인 사용자·역할·서버', risk: 'R', args: z.object({}),
    async run(ctx) {
      const me = await ctx.me();
      return { data: { profile: ctx.g.profile, server: ctx.api.server, ...me } };
    },
  }),
  cmd({
    name: 'auth.status', summary: '로컬 프로필 상태(서버 호출 없음)', risk: 'R', auth: false, mcp: false, args: z.object({}),
    async run(ctx) {
      const c = loadConfig();
      return { data: { default: c.default ?? null, current: ctx.g.profile, profiles: Object.fromEntries(Object.entries(c.profiles).map(([k, p]) => [k, {
        server: (() => { try { return new URL(p.url).host; } catch { return p.url; } })(), logged_in: !!p.user_id, user_id: p.user_id ?? null,
        kind: p.kind ?? null, display_name: p.display_name ?? null, read_only: !!p.read_only,
      }])), local_servers_allowed: allowLocalhost(), bundled_server: bundledHost() } };
    },
  }),
  cmd({
    name: 'auth.caps', summary: '내 AI 능력·실효 역할(get_my_caps)', risk: 'R', args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('get_my_caps') }; },
  }),
  cmd({
    name: 'config.get', summary: '로컬 설정 보기', risk: 'R', auth: false, mcp: false, args: z.object({}),
    async run() {
      const c = loadConfig();
      return { data: { default: c.default ?? null, settings: { egress_warn_mb: 50, egress_block_mb: 100, ...(c.settings ?? {}) }, profiles: Object.keys(c.profiles) } };
    },
  }),
  cmd({
    name: 'config.set', summary: '로컬 설정 바꾸기(default, read_only, egress_warn_mb, egress_block_mb)', risk: 'R', auth: false, mcp: false,
    positional: ['key', 'value'],
    args: z.object({ key: z.enum(['default', 'read_only', 'egress_warn_mb', 'egress_block_mb']), value: z.string() }),
    async run(ctx, a) {
      const c = loadConfig();
      if (a.key === 'default') {
        if (!c.profiles[a.value]) throw usage(`프로필 '${a.value}'이(가) 없습니다.`);
        c.default = a.value;
      } else if (a.key === 'read_only') {
        const p = c.profiles[ctx.g.profile];
        if (!p) throw usage(`프로필 '${ctx.g.profile}'이(가) 없습니다.`);
        p.read_only = /^(1|true|yes|on)$/i.test(a.value);
      } else {
        const n = Number(a.value);
        if (!Number.isFinite(n) || n < 1 || n > 10_000) throw usage('MB 값은 1~10000입니다.');
        c.settings = { ...(c.settings ?? {}), [a.key]: n };
      }
      saveConfig(c);
      return { data: { key: a.key, value: a.value, profile: a.key === 'read_only' ? ctx.g.profile : undefined } };
    },
  }),
  cmd({
    name: 'version', summary: 'CLI 버전과 서버의 앱 최신·최소 버전', risk: 'R', auth: false, args: z.object({}),
    async run(ctx) {
      let app: unknown = null;
      if (getProfile(ctx.g.profile)?.user_id) {
        try {
          app = (await ctx.api.select('app_meta', { select: 'workspace_name,min_app_version,latest_app_version,download_note,features' }))[0] ?? null;
        } catch { app = null; }
      }
      return { data: { cli_version: CLI_VERSION, node: process.version, app } };
    },
  }),
  cmd({
    name: 'usage', summary: '이 PC의 오늘 전송량(로컬 집계)', risk: 'R', auth: false, args: z.object({}),
    async run() {
      const l = egress.limits();
      return { data: { today_mb: +(egress.todayTotal() / 1048576).toFixed(2), warn_mb: l.warn / 1048576, block_mb: l.block / 1048576, scope: '이 PC만(프로젝트 전체 한도 아님)' } };
    },
  }),
  cmd({
    name: 'me.get', summary: '내 프로필', risk: 'R', args: z.object({}),
    async run(ctx) { return { data: await ctx.me() }; },
  }),
  cmd({
    name: 'me.update', summary: '내 표시 이름 바꾸기', risk: 'W', cap: 'profile', human: '본인',
    args: z.object({ name: z.string().trim().min(1).max(40).describe('새 표시 이름') }),
    async run(ctx, a) {
      await ctx.write('update_my_profile', { p_display_name: a.name });
      return { data: { display_name: a.name } };
    },
  }),
  cmd({
    name: 'me.password', summary: '내 비밀번호 바꾸기(사람 본인). 새 비밀번호는 화면 입력 또는 --password-stdin.', risk: 'A', human: '본인 사람', mcp: false,
    args: z.object({ password_stdin: z.boolean().optional() }),
    async run(ctx, a) {
      const me: Me = await ctx.me();
      if (me.is_ai) throw new PtError('FORBIDDEN', 'AI 계정 비밀번호는 관리자가 앱에서 관리합니다.');
      let pw: string;
      if (a.password_stdin) pw = readStdinLine();
      else {
        pw = await promptHidden('새 비밀번호: ');
        if (pw !== await promptHidden('한 번 더: ')) throw usage('두 입력이 다릅니다.');
      }
      if (pw.length < 8) throw new PtError('INVALID', '비밀번호는 8자 이상이어야 합니다.');
      if (ctx.g.dryRun) return { data: { plan: [{ auth: 'update_user_password' }], server_checked: false } };
      await changePassword(ctx.g.profile, pw);
      if (me.must_change_password) await ctx.write('clear_must_change_password', {}, { receipt: false });
      return { data: { changed: true } };
    },
  }),
  cmd({
    name: 'me.work', summary: '내 일감(담당 이슈·검토·마감 문서)', risk: 'R', untrusted: true, args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('get_my_work') }; },
  }),
  cmd({
    name: 'home', summary: '홈 화면 요약(get_home)', risk: 'R', untrusted: true, args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('get_home') }; },
  }),
  cmd({
    name: 'sync.state', summary: '마지막 변경 ID·바뀐 종류·안 읽은 알림 수', risk: 'R',
    args: z.object({ since: z.coerce.number().int().min(0).default(0).describe('이 변경 ID 이후') }),
    async run(ctx, a) { return { data: await ctx.api.read('get_sync_state', { p_since: a.since }) }; },
  }),
  cmd({
    name: 'member.list', summary: '구성원 목록(이름·역할·직군·AI 여부)', risk: 'R',
    args: z.object({ role: z.enum(['admin', 'editor', 'viewer', 'ai_drafter']).optional(), status: z.enum(['active', 'pending', 'disabled']).optional(), ai: A.bool('AI 계정만'), limit: A.limit, cursor: A.cursor, all: A.all }),
    async run(ctx, a) {
      const { paged } = await import('../registry/paging');
      return paged(ctx, 'profiles', {
        select: 'id,display_name,role,discipline,status,is_ai,delegate_of,created_at', key: 'created_at',
        filters: { deleted_at: 'is.null', role: a.role && `eq.${a.role}`, status: a.status && `eq.${a.status}`, is_ai: a.ai ? 'is.true' : undefined },
        limit: a.limit, cursor: a.cursor, all: a.all,
      });
    },
  }),
  cmd({
    name: 'notify.prefs.get', summary: '데스크톱 알림 설정', risk: 'R', args: z.object({}),
    async run(ctx) { return { data: await ctx.api.read('get_my_notification_prefs') }; },
  }),
  cmd({
    name: 'notify.prefs.set', summary: '데스크톱 알림 설정 바꾸기', risk: 'W', cap: 'notify', human: '사람 멤버',
    args: z.object({
      enabled: A.bool('알림 전체 켜기/끄기(--no-enabled)'),
      on: A.list('켤 종류(mention,assign,comment,schedule,publish,issue)'),
      off: A.list('끌 종류'),
    }),
    async run(ctx, a) {
      const cur = (await ctx.api.read<{ enabled?: boolean; kinds?: Record<string, boolean> } | null>('get_my_notification_prefs')) ?? {};
      const kinds = { ...(cur.kinds ?? {}) };
      for (const k of a.on ?? []) kinds[k] = true;
      for (const k of a.off ?? []) kinds[k] = false;
      const p: Record<string, unknown> = { kinds };
      if (a.enabled !== undefined) p.enabled = a.enabled;
      else if (cur.enabled !== undefined) p.enabled = cur.enabled;
      await ctx.write('save_my_notification_prefs', { p });
      return { data: p };
    },
  }),
  cmd({
    name: 'share.parse', summary: '공유 코드·링크 해석(DOC-12@v3, ITEM-45@DOC-12@v2, ISSUE-3, MSG-42, BUILD-0.0.4)', risk: 'R', auth: false,
    positional: ['code'], args: z.object({ code: z.string().min(1) }),
    async run(_ctx, a) {
      const t = parseShareCode(a.code);
      if (!t) throw usage('공유 코드를 해석하지 못했습니다.');
      return { data: { ...t, code: shareCode(t) } };
    },
  }),
  cmd({
    name: 'share.format', summary: '공유 코드·텍스트 만들기', risk: 'R', auth: false,
    positional: ['code'], args: z.object({ code: z.string().min(1).describe('DOC-12, ITEM-45 등'), title: z.string().optional(), version: z.coerce.number().int().positive().optional() }),
    async run(_ctx, a) {
      const t = parseShareCode(a.code);
      if (!t) throw usage('공유 코드를 해석하지 못했습니다.');
      const withV = (a.version && (t.kind === 'doc' || t.kind === 'item') ? { ...t, version: a.version } : t) as ShareTarget;
      return { data: { code: shareCode(withV), text: shareText(a.title ?? shareCode(withV), withV), link: `planningtool://open/${shareCode(withV)}` } };
    },
  }),
];
