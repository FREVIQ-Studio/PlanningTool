import { invoke, isTauri } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { rpc } from '../../lib/api';
import type { MyProfile } from '../../lib/types';
import type { Request, StudioContext } from './model';

import { LocalModels, localBuild, selectedModel, trial, vulkan } from './LocalModels';
export const names = {
  none: 'AI 미연결',
  local: '로컬 AI (Hugging Face)',
  codex: 'OpenAI · Codex',
  claude: 'Anthropic · Claude',
  gemini: 'Google · Gemini',
};
const models = {
  local: 'GGUF',
  none: '',
  codex: 'gpt-5.4',
  claude: 'claude-sonnet-4-6',
  gemini: 'gemini-2.5-pro',
};
const origins = {
  local: 'PC',
  none: '',
  codex: 'https://chatgpt.com',
  claude: 'https://api.anthropic.com',
  gemini: 'https://cloudcode-pa.googleapis.com',
};
type Provider = keyof typeof names;
export function target(p: Provider) {
  if (p === 'local') return names.local + ' · ' + selectedModel() + ' · ' + (vulkan() ? 'Vulkan' : 'CPU');
  return models[p] && origins[p] ? [names[p], origins[p], models[p]].join(' · ') : undefined;
}
const aborted = () => new DOMException('요청을 취소했습니다.', 'AbortError');
type Pending = {
  id: string;
  provider: Provider;
  request: Request;
  accept: () => void;
  cancel: () => void;
  running: boolean;
};

export function useProvider(key: string) {
  const { session, offline, profile } = useAuth();
  const [provider, set] = useState<Provider>(() => {
    if (trial || localBuild) return 'local';
    const saved = localStorage.getItem(key);
    return saved && Object.hasOwn(names, saved) ? (saved as Provider) : 'none';
  });
  const current = useRef(provider);
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh((x) => x + 1);
    window.addEventListener('studio-model', update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener('studio-model', update);
      window.removeEventListener('storage', update);
    };
  }, []);
  const enabled = useRef(false);
  enabled.current = !!session && !offline && profile?.status === 'active' && profile.role !== 'ai_drafter';
  const job = useRef<Pending | null>(null);
  const [pending, show] = useState<Pending | null>(null);
  const allowed = enabled.current;
  useEffect(() => () => job.current?.cancel(), [allowed]);
  const generate = useCallback<StudioContext['generate']>(
    async (request) => {
      if (!enabled.current) throw Error('온라인 사용자 계정으로 로그인하세요.');
      if (!isTauri()) throw Error('Folio 데스크톱 앱에서 연결하세요.');
      if (job.current) throw Error('진행 중인 요청을 먼저 마치세요.');
      const { signal, prompt, task } = request;
      if (signal?.aborted) throw aborted();
      if (!prompt.trim() || new TextEncoder().encode(prompt).length > 131072 || prompt.includes('\0'))
        throw Error('전송 본문을 확인하세요. 최대 128 KiB입니다.');
      const id = crypto.randomUUID();
      const provider = current.current;
      if ((trial || localBuild) && provider !== 'local') throw Error('로컬 AI만 사용할 수 있습니다.');
      if (!target(provider)) throw Error('AI 제공자와 모델을 설정하세요.');
      return new Promise<string>((resolve, reject) => {
        const clear = () => {
          signal?.removeEventListener('abort', cancel);
          if (job.current?.id === id) {
            job.current = null;
            show(null);
          }
        };
        function cancel() {
          if (job.current?.id !== id) return;
          if (job.current.running) void invoke('studio_cancel', { id }).catch(() => {});
          clear();
          reject(aborted());
        }
        function accept() {
          if (!enabled.current || signal?.aborted) return cancel();
          if (job.current?.id !== id || job.current.running) return;
          job.current = { ...job.current, running: true };
          show(job.current);
          if (provider === 'local') {
            void invoke<string>('local_ai', {
              action: 'generate',
              model: selectedModel(),
              vulkan: vulkan(),
              id,
              prompt,
            })
              .then(resolve, (e) => reject(Error(String(e))))
              .finally(clear);
            return;
          }
          void rpc<MyProfile[]>('get_my_profile')
            .catch(() => {
              throw '현재 권한을 확인할 수 없습니다.';
            })
            .then(([fresh]) => {
              if (job.current?.id !== id || signal?.aborted || !enabled.current) throw aborted();
              if (
                !fresh ||
                fresh.id !== profile?.id ||
                fresh.status !== 'active' ||
                fresh.role === 'ai_drafter' ||
                fresh.must_change_password
              )
                throw '현재 계정으로 전송할 수 없습니다.';
              if (current.current !== provider) throw '전송 대상이 변경되었습니다. 다시 확인하세요.';
              return invoke<string>('studio_generate', {
                id,
                provider,
                model: models[provider],
                prompt,
                consent: true,
              });
            })
            .then(resolve, (e) => reject(Error(typeof e === 'string' ? e : 'AI 실행에 실패했습니다.')))
            .finally(clear);
        }
        signal?.addEventListener('abort', cancel, { once: true });
        job.current = { id, provider, request: { task, prompt }, cancel, accept, running: false };
        if (provider === 'local') accept();
        else show(job.current);
      });
    },
    [profile?.id],
  );
  return {
    generate,
    provider,
    select: (p: Provider) => {
      if ((trial || localBuild) && p !== 'local') return;
      current.current = p;
      set(p);
      localStorage.setItem(key, p);
    },
    dialog:
      pending &&
      (pending.provider === 'local' ? (
        <div className="ais-row" role="status">
          이 PC에서 답변 작성 중 · 최대 120초 <button onClick={pending.cancel}>취소</button>
        </div>
      ) : (
        <Consent job={pending} />
      )),
  };
}

function Consent({ job }: { job: Pending }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="ais-consent"
      onCancel={(e) => {
        e.preventDefault();
        job.cancel();
      }}
    >
      <h2>{job.running ? '응답을 기다리는 중…' : '외부 AI 전송 확인'}</h2>
      <strong>
        {target(job.provider)} · {job.request.task}
      </strong>
      <p>
        설치된 CLI의 로그인 계정으로 아래 전문을 보냅니다. 팀의 반출 권한과 민감 정보를 확인하세요. 제공자
        정책에 따라 기록되거나 비용이 발생할 수 있습니다.
      </p>
      <pre dir="auto">{job.request.prompt}</pre>
      <div className="ais-row">
        <button autoFocus onClick={job.cancel}>
          취소
        </button>
        {!job.running && (
          <button className="ais-primary" onClick={job.accept}>
            이번만 동의하고 전송
          </button>
        )}
      </div>
    </dialog>
  );
}

export function Assistant({
  ctx,
  provider,
  select,
}: {
  ctx: StudioContext;
  provider: Provider;
  select: (p: Provider) => void;
}) {
  const [status, setStatus] = useState<Partial<Record<Provider, string>>>({});
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  async function check() {
    const message = await invoke<string>('studio_check', { provider }).catch((e) =>
      typeof e === 'string' ? e : '데스크톱 앱에서 확인하세요.',
    );
    setStatus((s) => ({ ...s, [provider]: message }));
  }
  return (
    <div className="ais-pad">
      <h3>AI 연결</h3>
      <div className="ais-row">
        <select aria-label="AI 제공자" value={provider} onChange={(e) => select(e.target.value as Provider)}>
          {Object.entries(names)
            .filter(([k]) => (!trial && !localBuild) || k === 'local')
            .map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
        </select>
        <button hidden={provider === 'local'} disabled={!target(provider)} onClick={check}>
          설치 확인
        </button>
      </div>
      <p>{target(provider) ?? '전송할 제공자를 먼저 선택하세요.'}</p>
      {provider === 'local' ? (
        <LocalModels />
      ) : (
        <p role="status">{status[provider] ?? '이 PC에 공식 CLI를 설치하고 터미널에서 먼저 로그인하세요.'}</p>
      )}
      <p>도구 사용 없이 텍스트만 요청합니다. 제한 시간은 120초입니다. 기획서는 자동 첨부되지 않습니다.</p>
      <textarea
        aria-label="질문"
        rows={6}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="검토할 내용과 질문을 입력하세요."
      />
      <button
        disabled={!prompt.trim() || !target(provider)}
        className="ais-primary"
        onClick={() => {
          setAnswer('');
          void ctx.generate({ task: '직접 질문', prompt }).then(setAnswer, (e) => ctx.notify(e.message));
        }}
      >
        {provider === 'local' ? '이 PC에서 질문' : '전송 내용 확인'}
      </button>
      {answer && (
        <>
          <h3>응답 미리보기</h3>
          <pre>{answer}</pre>
        </>
      )}
    </div>
  );
}
