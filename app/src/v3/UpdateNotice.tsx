// v0.3 업데이트 자동 알림: 시작할 때와 6시간마다 GitHub Releases의 latest.json을 확인한다(Tauri updater).
// v0.3.2: 새 버전이면 앱 안 배너와 함께 Windows 알림을 버전마다 한 번 띄우고, 저장하지 않은 편집이 있으면 설치 전에 경고한다.
// 설치 파일 서명은 updater가 공개 키로 검증한다. 토큰이나 비밀 값은 쓰지 않는다(공개 저장소).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../lib/native';
import { unsavedEdits } from '../lib/unsaved';
import { useAsk } from '../components/ui';
import { showDesktopToast } from './desktopNotify';
import { Button, IconButton } from '../components/ui/index';
import { cleanReleaseNotes, type ReleaseNote } from '../whatsnew/notes';
import { notesBetween } from '../whatsnew/seen';
import { WhatsNewDialog } from '../whatsnew/WhatsNewDialog';

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface AvailableUpdate {
  version: string;
  notes?: string;
  /** 지금 버전 다음부터 새 버전까지의 패치 내역(latest.json의 folio_notes) */
  releases?: ReleaseNote[];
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
      releases: notesBetween(cleanReleaseNotes(update.rawJson?.folio_notes), update.currentVersion, update.version),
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

// 같은 버전 알림은 이 PC에서 한 번만
const TOASTED_KEY = 'pt-update-toasted';
export async function notifyUpdate(version: string): Promise<void> {
  try { if (localStorage.getItem(TOASTED_KEY) === version) return; localStorage.setItem(TOASTED_KEY, version); } catch { /* 저장 못 해도 알림은 띄움 */ }
  await showDesktopToast({ title: `Folio 새 버전 ${version}`, body: '앱 위쪽의 "지금 업데이트"를 누르면 설치하고 다시 시작합니다.', path: '' }).catch(() => {});
}

// v0.3.4 설정 화면의 "업데이트 확인": 배너(UpdateNotice)가 등록한 함수를 불러 같은 상태·설치 흐름을 쓴다.
export type ManualCheckResult =
  | { kind: 'latest' }
  | { kind: 'available'; version: string }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string };
let manualCheck: (() => Promise<ManualCheckResult>) | null = null;
let manualInstall: (() => Promise<void>) | null = null;
export function checkForUpdatesNow(): Promise<ManualCheckResult> {
  return manualCheck ? manualCheck() : Promise.resolve({ kind: 'disabled' });
}
export function installUpdateNow(): Promise<void> {
  return manualInstall ? manualInstall() : Promise.resolve();
}

type State =
  | { kind: 'idle' }
  | { kind: 'available'; update: AvailableUpdate }
  | { kind: 'installing'; update: AvailableUpdate; percent: number | null }
  | { kind: 'error'; message: string };

export function UpdateNotice({ api = tauriUpdater, notify = notifyUpdate, pending = unsavedEdits, confirm }: {
  api?: UpdaterApi;
  notify?: (version: string) => void | Promise<void>;
  pending?: () => string[];
  confirm?: (message: string) => Promise<boolean>;
}) {
  const ask = useAsk();
  const confirmInstall = confirm ?? (async (message: string) => !!await ask({ title: '저장하지 않은 편집', message, confirm: '업데이트', danger: true }));
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);

  const checkNow = useCallback(async () => {
    try {
      const update = await api.check();
      if (update) {
        setState((prev) => prev.kind === 'installing' ? prev : { kind: 'available', update });
        void notify(update.version);
      }
    } catch { /* 네트워크 오류·릴리스 없음은 조용히 다음 확인을 기다린다 */ }
  }, [api, notify]);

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

  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    manualCheck = async () => {
      if (!await api.enabled()) return { kind: 'disabled' };
      try {
        const update = await api.check();
        if (!update) return { kind: 'latest' };
        setDismissed(null);
        setState((prev) => prev.kind === 'installing' ? prev : { kind: 'available', update });
        return { kind: 'available', version: update.version };
      } catch (e) {
        return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
      }
    };
    manualInstall = async () => {
      const s = stateRef.current;
      if (s.kind === 'available') await installRef.current(s.update);
    };
    return () => { manualCheck = null; manualInstall = null; };
  }, [api]);

  const install = async (update: AvailableUpdate) => {
    const edits = pending();
    if (edits.length && !await confirmInstall(`저장하지 않은 편집이 있습니다: ${edits.join(', ')}. 업데이트하면 앱이 다시 시작되어 저장하지 않은 내용을 잃을 수 있습니다. 먼저 저장하려면 취소하세요.`)) return;
    setState({ kind: 'installing', update, percent: null });
    try {
      await update.install((done, total) => setState({ kind: 'installing', update, percent: total ? Math.round((done / total) * 100) : null }));
      await api.relaunch();
    } catch (e) {
      setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };

  const installRef = useRef(install);
  installRef.current = install;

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
      {!!update.releases?.length && <Button onClick={() => setPreview(true)}>바뀌는 점 보기</Button>}
      <Button onClick={() => setDismissed(update.version)}>나중에</Button>
      {preview && <WhatsNewDialog title={`새 버전 ${update.version}에서 바뀌는 점`} notes={update.releases ?? []} onClose={() => setPreview(false)} />}
    </>}
  </div>;
}
