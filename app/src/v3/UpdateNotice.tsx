// v0.3 업데이트 자동 알림: 시작할 때와 6시간마다 GitHub Releases의 latest.json을 확인한다(Tauri updater).
// 설치 파일 서명은 updater가 공개 키로 검증한다. 토큰이나 비밀 값은 쓰지 않는다(공개 저장소).
import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../lib/native';
import { Button, IconButton } from '../components/ui/index';

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface AvailableUpdate {
  version: string;
  notes?: string;
  install(onProgress: (done: number, total: number | null) => void): Promise<void>;
}

export interface UpdaterApi {
  enabled(): Promise<boolean>;
  check(): Promise<AvailableUpdate | null>;
  relaunch(): Promise<void>;
}

// 실제 Tauri 연결. 웹 실행(개발 브라우저)이나 키 없는 빌드에서는 아무것도 하지 않는다.
export const tauriUpdater: UpdaterApi = {
  async enabled() {
    if (!isTauri) return false;
    try { return await invoke<boolean>('updater_enabled'); } catch { return false; }
  },
  async check() {
    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check({ timeout: 30_000 });
    if (!update) return null;
    return {
      version: update.version,
      notes: update.body ?? undefined,
      install: async (onProgress) => {
        let done = 0;
        let total: number | null = null;
        await update.downloadAndInstall((event) => {
          if (event.event === 'Started') total = event.data.contentLength ?? null;
          if (event.event === 'Progress') { done += event.data.chunkLength; onProgress(done, total); }
        });
      },
    };
  },
  async relaunch() {
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  },
};

type State =
  | { kind: 'idle' }
  | { kind: 'available'; update: AvailableUpdate }
  | { kind: 'installing'; update: AvailableUpdate; percent: number | null }
  | { kind: 'error'; message: string };

export function UpdateNotice({ api = tauriUpdater }: { api?: UpdaterApi }) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [dismissed, setDismissed] = useState<string | null>(null);

  const checkNow = useCallback(async () => {
    try {
      const update = await api.check();
      if (update) setState((prev) => prev.kind === 'installing' ? prev : { kind: 'available', update });
    } catch { /* 네트워크 오류·릴리스 없음은 조용히 다음 확인을 기다린다 */ }
  }, [api]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let gone = false;
    void api.enabled().then((on) => {
      if (!on || gone) return;
      void checkNow();
      timer = setInterval(() => void checkNow(), UPDATE_CHECK_INTERVAL_MS);
    });
    return () => { gone = true; if (timer) clearInterval(timer); };
  }, [api, checkNow]);

  const install = async (update: AvailableUpdate) => {
    setState({ kind: 'installing', update, percent: null });
    try {
      await update.install((done, total) => setState({ kind: 'installing', update, percent: total ? Math.round((done / total) * 100) : null }));
      await api.relaunch();
    } catch (e) {
      setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };

  if (state.kind === 'idle') return null;
  if (state.kind === 'error') return <div className="banner err v3-update" role="alert">
    업데이트를 설치하지 못했습니다. 잠시 뒤 다시 시도하세요. <span className="small muted">{state.message.slice(0, 200)}</span>
    <IconButton label="닫기" onClick={() => setState({ kind: 'idle' })}><X size={15} /></IconButton>
  </div>;
  if (state.kind === 'available' && dismissed === state.update.version) return null;
  const update = state.update;
  return <div className="banner info v3-update" role="status">
    <Download size={16} />
    <span>새 버전 <strong>{update.version}</strong>이 나왔습니다.{state.kind === 'installing' && ` 내려받는 중${state.percent !== null ? ` ${state.percent}%` : '…'} 설치가 끝나면 앱이 다시 시작됩니다.`}</span>
    {state.kind === 'available' && <>
      <Button variant="primary" onClick={() => void install(update)}><RefreshCw size={14} /> 지금 업데이트</Button>
      <Button onClick={() => setDismissed(update.version)}>나중에</Button>
    </>}
  </div>;
}
