import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { BridgeError } from './errors.mjs';
import { tokenStore, windowsKeyring } from './keyring.mjs';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const loginRequired = () => new BridgeError('LOGIN_REQUIRED', 'CLI에서 AI 계정으로 로그인하세요.');
const authError = () => new BridgeError('AUTH_FAILED', 'AI 계정 인증에 실패했습니다. 로그인 상태를 확인하세요.');

export function validateConfig(url, key) {
  let parsed;
  try { parsed = new URL(url); } catch {}
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password
    || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new BridgeError('CONFIG', '프로젝트의 HTTPS 원본 URL을 입력하세요.');
  }
  if (typeof key !== 'string' || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw new BridgeError('CONFIG', 'Supabase publishable 키를 입력하세요.');
  }
  return { url: parsed.origin, key };
}

function client(config, fetchImpl, accessToken) {
  return createClient(config.url, config.key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    ...(accessToken && { accessToken: async () => accessToken }),
    global: {
      fetch: async (url, init) => {
        if (new URL(url).origin !== config.url) throw new Error('Unexpected origin');
        const timeout = AbortSignal.timeout(8000);
        return fetchImpl(url, {
          ...init,
          redirect: 'error',
          signal: init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout,
        });
      },
    },
  });
}

async function requireAI(config, fetchImpl, session, expectedId) {
  if (!session || typeof session.access_token !== 'string'
    || !/^[\x21-\x7e]+$/.test(session.refresh_token ?? '')
    || !Number.isFinite(session.expires_at) || !UUID.test(session.user?.id)
    || (expectedId && expectedId !== session.user.id)) throw authError();
  const api = client(config, fetchImpl, session.access_token);
  const { data, error } = await api.rpc('get_my_profile').maybeSingle().retry(false);
  if (error) throw authError();
  if (data?.id !== session.user.id || data.role !== 'ai_drafter'
    || data.status !== 'active' || data.must_change_password !== false) {
    throw new BridgeError('AI_REQUIRED', '활성 상태로 승인된 AI 계정이 필요합니다.');
  }
  return {
    id: session.user.id, role: data.role, api, config,
    expiresAt: session.expires_at * 1000,
    secrets: [session.access_token, session.refresh_token],
  };
}

export async function openSession({
  directory = process.env.APPDATA && join(process.env.APPDATA, 'PlanningTool'),
  keyring,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!directory) throw new BridgeError('CONFIG', 'Windows APPDATA 경로를 확인하세요.');
  await mkdir(directory, { recursive: true });
  const configPath = join(directory, 'ai-bridge.json');
  const vault = keyring ?? windowsKeyring(join(directory, 'ai-bridge.lock'));
  let access;

  function namespace(config) {
    return `planningtool-ai/${new URL(config.url).host}`;
  }

  async function loadConfig() {
    let json;
    try { json = await readFile(configPath, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    try {
      const { url, key } = JSON.parse(json);
      return validateConfig(url, key);
    } catch {
      throw new BridgeError('CONFIG', '저장한 AI 브리지 설정을 읽을 수 없습니다.');
    }
  }

  async function saveConfig(config) {
    const temp = `${configPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(config) + '\n', { flag: 'wx' });
      await rename(temp, configPath);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async function get({ force = false, previous } = {}) {
    return vault.withLock(async () => {
      const config = await loadConfig();
      if (!config) throw loginRequired();
      const ns = namespace(config);
      const id = await vault.read(`${ns}/current`);
      if (!id || !UUID.test(id)) throw loginRequired();
      if (previous && (previous.id !== id || previous.config.url !== config.url)) {
        throw new BridgeError('ACCOUNT_CHANGED', 'AI 계정이 바뀌었습니다. 다시 실행하세요.');
      }
      if (access?.id === id && access.config.url === config.url && access.config.key === config.key
        && access.expiresAt > Date.now() + 30_000 && (!force || access !== previous)) return access;

      const tokens = tokenStore(vault, `${ns}/${id}`);
      const refreshToken = await tokens.read();
      if (!refreshToken) throw loginRequired();
      access = undefined;
      const { data, error } = await client(config, fetchImpl).auth.refreshSession({ refresh_token: refreshToken });
      if (error || data.session?.user?.id !== id || !/^[\x21-\x7e]+$/.test(data.session.refresh_token ?? '')) {
        throw authError();
      }
      // Persist the rotated token before the profile query, which can fail independently.
      await tokens.write(data.session.refresh_token);
      access = await requireAI(config, fetchImpl, data.session, id);
      return access;
    });
  }

  return {
    get,
    close: () => vault.close?.(),
    async login(inputConfig, email, password) {
      const config = validateConfig(inputConfig.url, inputConfig.key);
      return vault.withLock(async () => {
        const existing = await loadConfig();
        if (existing && existing.url !== config.url) {
          throw new BridgeError('PROJECT_MISMATCH', '이 브리지에는 이미 다른 프로젝트 URL이 고정되어 있습니다.');
        }
        const { data, error } = await client(config, fetchImpl).auth.signInWithPassword({ email, password });
        if (error) throw authError();
        const verified = await requireAI(config, fetchImpl, data.session);
        const ns = namespace(config);
        const previousId = await vault.read(`${ns}/current`);
        await tokenStore(vault, `${ns}/${verified.id}`).write(data.session.refresh_token);
        await saveConfig(config);
        if (previousId && UUID.test(previousId) && previousId !== verified.id) {
          await tokenStore(vault, `${ns}/${previousId}`).clear();
        }
        await vault.write(`${ns}/current`, verified.id);
        access = verified;
        return { id: verified.id, role: verified.role };
      });
    },
    async logout() {
      return vault.withLock(async () => {
        access = undefined;
        const config = await loadConfig();
        if (config) {
          const ns = namespace(config);
          const id = await vault.read(`${ns}/current`);
          if (id && UUID.test(id)) await tokenStore(vault, `${ns}/${id}`).clear();
          await vault.remove(`${ns}/current`);
        }
        return { logged_out: true };
      });
    },
  };
}
