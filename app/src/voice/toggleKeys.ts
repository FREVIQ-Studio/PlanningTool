// 마이크·헤드셋 끄기 전역 단축키. 정하지 않으면 없다. 음성에 들어가 있는 동안만 키를 잡아 평소에는 다른 프로그램이 그대로 쓴다.
// 앱(Tauri)에서는 Windows 전역 단축키, 브라우저 실행에서는 앱 안에서만 된다.
import { isTauri } from '../lib/native';
import { getVoicePrefs, subscribeVoicePrefs } from './prefs';
import { comboFromEvent, pttKeyProblem } from './ptt';

export type VoiceToggle = 'mute' | 'deafen';
const TOGGLES: VoiceToggle[] = ['mute', 'deafen'];
const NAME: Record<VoiceToggle, string> = { mute: '마이크', deafen: '헤드셋' };

/** 쓸 키. 푸시투톡 키와 같으면 푸시투톡이 앞선다 */
function wanted(which: VoiceToggle): string | null {
  const p = getVoicePrefs();
  const key = which === 'mute' ? p.muteKey : p.deafenKey;
  if (!key || pttKeyProblem(key)) return null;
  if (p.talkMode === 'ptt' && p.pttKey === key) return null;
  return which === 'deafen' && p.muteKey === key ? null : key;
}

/** 키를 잡고 누를 때마다 onToggle을 부른다. 설정을 바꾸면 따라간다. onError(null)은 앞 오류가 풀렸다는 뜻. 끄는 함수를 돌려준다 */
export function startToggleKeys(onToggle: (which: VoiceToggle) => void, onError: (msg: string | null) => void = () => {}): () => void {
  const now: Record<VoiceToggle, string | null> = { mute: null, deafen: null };
  const failed: Partial<Record<VoiceToggle, string>> = {};
  let stopped = false;
  let unlisten: (() => void) | null = null;
  // 키를 서로 바꿔 정해도 엇갈리지 않게 차례로 보낸다
  let queue: Promise<unknown> = Promise.resolve();
  const send = (which: VoiceToggle, combo: string | null) => {
    queue = queue.then(async () => {
      const { invoke } = await import('@tauri-apps/api/core');
      const had = failed[which];
      try {
        await invoke('set_voice_toggle_shortcut', { which, combo });
        delete failed[which];
      } catch (e) {
        failed[which] = `${NAME[which]} 끄기 단축키를 켜지 못했습니다: ${String((e as Error)?.message ?? e)}`;
      }
      if (!stopped && (had || failed[which])) onError(failed.mute ?? failed.deafen ?? null);
    }).catch(() => {});
  };
  const apply = () => {
    if (stopped) return;
    const changed = TOGGLES.filter((w) => wanted(w) !== now[w]);
    // 먼저 모두 놓고 다시 잡는다(마이크 키를 헤드셋 키로 옮긴 경우)
    if (isTauri) for (const w of changed) if (now[w]) send(w, null);
    for (const w of changed) {
      now[w] = wanted(w);
      if (isTauri && now[w]) send(w, now[w]);
    }
  };
  const down = (e: KeyboardEvent) => {
    const which = e.repeat ? undefined : TOGGLES.find((w) => now[w] && comboFromEvent(e) === now[w]);
    if (which) { e.preventDefault(); onToggle(which); }
  };
  if (isTauri) {
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<VoiceToggle>('voice-toggle', (e) => { if (!stopped && TOGGLES.includes(e.payload)) onToggle(e.payload); }))
      .then((un) => { if (stopped) un(); else unlisten = un; })
      .catch(() => {});
  } else window.addEventListener('keydown', down);
  apply();
  const unsub = subscribeVoicePrefs(apply);
  return () => {
    stopped = true;
    unsub();
    unlisten?.();
    if (isTauri) for (const w of TOGGLES) { if (now[w]) send(w, null); }
    else window.removeEventListener('keydown', down);
  };
}
