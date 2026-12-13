import { consented, share, getView, subscribe } from '../ai-studio/core/chat';
import { useAuth } from '../auth/AuthProvider';
import { useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { names, useProvider } from '../ai-studio/core/provider';
import { localBuild, trial } from '../ai-studio/core/LocalModels';
import { openExternal } from '../lib/native';
import { Card } from '../components/ui/index';
import './ai.css';

const links = {
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli/',
  gemini: 'https://antigravity.google/docs/cli/',
};
type Remote = keyof typeof links;
type State = { installed: boolean; connected: boolean; account?: string };

function Connection({ provider }: { provider: Remote }) {
  const uid = useAuth().profile?.id ?? '';
  useSyncExternalStore(subscribe, getView);
  const [state, set] = useState<State>();
  const [message, notify] = useState('');
  const [busy, work] = useState('');
  const active = useRef('');
  function stop() {
    if (active.current) void invoke('studio_cancel', { id: active.current }).catch(() => {});
  }
  async function run(action: 'status' | 'login') {
    if (!isTauri()) {
      notify('Windows용 Folio 앱에서 연결하세요.');
      return;
    }
    const id = crypto.randomUUID();
    active.current = id;
    work(action);
    notify(action === 'login' ? '새 창에서 구독 계정으로 로그인하세요.' : '확인 중…');
    try {
      const next = await invoke<State>('studio_check', { id, provider, action });
      if (active.current !== id) return;
      set(next);
      notify(
        !next.installed
          ? '공식 프로그램을 설치한 뒤 다시 확인하세요.'
          : !next.connected
            ? '공식 프로그램에서 구독 계정을 선택하세요.'
            : '',
      );
    } catch (e) {
      if (active.current === id) {
        set(undefined);
        notify(typeof e === 'string' ? e : '연결에 실패했습니다. 다시 시도하세요.');
      }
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
  return (
    <section>
      <div className="ai-actions">
        <strong>{names[provider]}</strong>
        <span className="small muted">
          {!state
            ? '상태 확인 전'
            : !state.installed
              ? '설치 필요'
              : state.connected
                ? '설치됨 · 로그인됨' + (state.account ? ' · ' + state.account : '')
                : '설치됨 · 구독 로그인 필요'}
        </span>
        {state?.installed === false && (
          <button
            className="btn"
            onClick={() =>
              void openExternal(links[provider]).catch(() => notify('브라우저를 열 수 없습니다.'))
            }
          >
            설치 안내
          </button>
        )}
        <button
          className="btn"
          disabled={!!busy || !state?.installed || state.connected}
          onClick={() => void run('login')}
        >
          로그인
        </button>
        <button className="btn" disabled={!!busy} onClick={() => void run('status')}>
          연결 확인
        </button>
        {busy === 'login' && (
          <button className="btn" onClick={stop}>
            취소
          </button>
        )}
      </div>
      <label>
        <input
          type="checkbox"
          checked={consented(uid, provider)}
          onChange={(e) => share(uid, provider, e.target.checked)}
        />{' '}
        이 회사와 팀 기획서 공유에 동의합니다
      </label>
      {message && <small role="status">{message}</small>}
    </section>
  );
}

export function AIConnections() {
  const { provider, select } = useProvider();
  if (localBuild || trial) return <Card>이 버전에서는 로컬 AI만 쓸 수 있습니다.</Card>;
  return (
    <Card className="ai-settings">
      <label className="ai-actions">
        <strong>기본 AI</strong>
        <select value={provider} onChange={(e) => select(e.target.value as typeof provider)}>
          {Object.entries(names).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p>AI 스튜디오와 시나리오 질문에 함께 적용됩니다. 로그인 후 기획서 옆에서 대화하세요.</p>
      <p className="small muted">
        로그인과 계정 변경은 각 회사의 공식 프로그램에서 합니다. Gemini는 Antigravity에서 로그인하세요. 모델은
        채팅에서 선택합니다. 로그인 표시만으로 구독 등급이나 남은 사용량까지 확인할 수는 없습니다.
      </p>
      {(['claude', 'codex', 'gemini'] as const).map((p) => (
        <Connection key={p} provider={p} />
      ))}
      <p className="small muted">
        공유를 켜면 질문과 내가 볼 수 있는 모든 팀 기획서의 제목·본문·이전 버전과 저장 전 원고가 해당 AI
        회사로 전송될 수 있습니다. 공유를 끄면 해당 회사의 채팅을 종료합니다.
      </p>
      <p className="small muted">로컬 AI는 AI 스튜디오의 AI 연결 탭에서 모델을 받을 수 있습니다.</p>
    </Card>
  );
}
