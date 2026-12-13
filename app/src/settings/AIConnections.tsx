import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { names, useProvider, type Provider } from '../ai-studio/core/provider';
import { localBuild, trial } from '../ai-studio/core/LocalModels';
import { openExternal } from '../lib/native';
import { Card } from '../components/ui/index';
import './ai.css';

const links = {
  claude: 'https://platform.claude.com/settings/keys',
  codex: 'https://developers.openai.com/codex/cli/',
  gemini: 'https://aistudio.google.com/apikey',
};
type Remote = keyof typeof links;
type State = {
  installed: boolean;
  connected: boolean;
  account?: string;
  models?: string[];
};
function Connection({ provider, profile, prefix }: { provider: Remote; profile: string; prefix: string }) {
  const codex = provider === 'codex';
  const storage = prefix + '.' + provider;
  const [state, set] = useState<State>();
  const [message, notify] = useState('');
  const [busy, work] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const active = useRef('');
  const model = localStorage.getItem(storage) ?? '';
  function choose(value: string) {
    if (value) localStorage.setItem(storage, value);
    else localStorage.removeItem(storage);
    window.dispatchEvent(new Event('studio-model'));
  }
  function stop() {
    if (active.current) void invoke('studio_cancel', { id: active.current }).catch(() => {});
  }
  async function run(action: 'status' | 'check' | 'login' | 'logout') {
    if (!isTauri()) {
      notify('Windows용 Folio 앱에서 연결하세요.');
      return;
    }
    const id = crypto.randomUUID();
    active.current = id;
    work(action);
    notify(action === 'login' && codex ? '브라우저에서 로그인을 마치세요. 최대 2분 기다립니다.' : '확인 중…');
    try {
      const call = invoke<State>('studio_check', {
        id,
        provider,
        profile,
        action,
        secret: action === 'login' && !codex ? input.current?.value.trim() : undefined,
      });
      if (input.current) input.current.value = '';
      const next = await call;
      if (active.current !== id) return;
      set(next);
      if (!next.connected) choose('');
      else if (next.models) choose(next.models.includes(model) ? model : next.models[0]);
      notify(
        next.connected
          ? action === 'status'
            ? '연결 확인을 누르면 모델 목록을 불러옵니다.'
            : '모델 목록을 가져왔습니다.'
          : '',
      );
    } catch (e) {
      if (active.current === id) notify(typeof e === 'string' ? e : '연결에 실패했습니다. 다시 시도하세요.');
    } finally {
      if (active.current === id) {
        active.current = '';
        work('');
      }
    }
  }
  useEffect(() => {
    void run('status');
    return () => {
      stop();
      active.current = '';
    };
  }, []);
  const missing = state?.installed === false;
  const list = state?.models ?? (model ? [model] : []);
  return (
    <section>
      <div className="ai-actions">
        <strong>{names[provider]}</strong>
        <span className="small muted">
          {codex ? (missing ? '설치 필요' : state ? '설치됨' : '설치 확인 중') : '설치 불필요'} ·{' '}
          {state?.connected ? (state.account ?? '개인 API 키 저장됨') : '미연결'}
        </span>
      </div>
      {missing && (
        <p>
          OpenAI의 Windows용 Codex CLI를 설치한 뒤 연결 확인을 누르세요. 터미널에서 로그인할 필요가 없습니다.
        </p>
      )}
      <div className="ai-actions">
        {!codex && (
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            maxLength={1000}
            aria-label={names[provider] + ' API 키'}
            placeholder={state?.connected ? '새 API 키' : 'API 키 붙여넣기'}
            ref={input}
            disabled={!!busy}
          />
        )}
        {!missing && (
          <button className="btn" disabled={!!busy} onClick={() => void run('login')}>
            {codex ? '로그인' : state?.connected ? '키 교체' : '키로 로그인'}
          </button>
        )}
        {(missing || !codex) && (
          <button
            className="btn"
            onClick={() =>
              void openExternal(links[provider]).catch(() => notify('브라우저를 열 수 없습니다.'))
            }
          >
            {codex ? '설치 안내' : '키 발급받기'}
          </button>
        )}
        <button className="btn" disabled={!!busy} onClick={() => void run('check')}>
          연결 확인
        </button>
        {state?.connected && (
          <button className="btn" disabled={!!busy} onClick={() => void run('logout')}>
            {codex ? '로그아웃' : '로그아웃 · 키 삭제'}
          </button>
        )}
        {busy && (
          <button className="btn" onClick={stop}>
            취소
          </button>
        )}
      </div>
      <div className="ai-actions">
        <select
          aria-label={names[provider] + ' 모델'}
          disabled={!state?.connected || !list.length || !!busy}
          value={model}
          onChange={(e) => choose(e.target.value)}
        >
          {!list.length && <option value="">연결 후 모델 선택</option>}
          {list.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <small role="status">{message}</small>
      </div>
    </section>
  );
}

export function AIConnections() {
  const { profile } = useAuth();
  const { key, provider, select } = useProvider();
  if (localBuild || trial) return <Card>이 버전에서는 로컬 AI만 쓸 수 있습니다.</Card>;
  if (!profile) return null;
  return (
    <Card className="ai-settings">
      <label className="ai-actions">
        <strong>기본 AI</strong>
        <select value={provider} onChange={(e) => select(e.target.value as Provider)}>
          {Object.entries(names).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p>AI 스튜디오와 시나리오 질문에 함께 적용됩니다. 외부로 보낼 때마다 내용을 먼저 확인합니다.</p>
      <p className="small muted">
        Claude와 Gemini는 구독과 별도로 API 요금이 들 수 있습니다. 키는 이 PC의 Windows 자격 증명 관리자에만
        저장합니다. Codex는 Folio 전용으로 ChatGPT에 로그인합니다.
      </p>
      {(['claude', 'codex', 'gemini'] as const).map((p) => (
        <Connection key={key + p} prefix={key} profile={profile.id} provider={p} />
      ))}
      <p className="small muted">
        로컬 AI를 쓰려면 기본 AI에서 선택하고 AI 스튜디오의 AI 연결 탭에서 모델을 받으세요.
      </p>
    </Card>
  );
}
