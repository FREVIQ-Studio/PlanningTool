// 푸시투톡: 키를 누르는 동안만 말한다. 앱(Tauri)에서는 Windows 전역 단축키로, 다른 앱을 쓰는 중에도 된다.
// 브라우저 실행에서는 앱 안에서만 된다.
import { isTauri } from '../lib/native';
import { getVoicePrefs, subscribeVoicePrefs } from './prefs';

const MODS = ['Control', 'Alt', 'Shift', 'Meta'];

/** 키 이름: KeyA → A, Digit1 → 1, 나머지는 code 그대로(F8, Backquote, CapsLock …) */
export function keyName(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return code;
}

/** 누른 키를 단축키 표기로. 수정 키만 눌렀으면 null */
export function comboFromEvent(e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): string | null {
  if (!e.code || MODS.some((m) => e.code.startsWith(m))) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Super');
  parts.push(keyName(e.code));
  return parts.join('+');
}

/** 다른 키 없이 눌러도 글자 입력을 망치지 않는 키 */
const SOLO_OK = /^(F([1-9]|1\d|2[0-4])|Backquote|CapsLock|ScrollLock|Pause|Insert|Home|End|PageUp|PageDown|Numpad.*|Media.*|AudioVolume.*)$/;

/** 푸시투톡 키로 쓸 수 있는가(Rust의 parse_ptt와 같은 규칙). 안 되면 까닭 */
export function pttKeyProblem(combo: string): string | null {
  const parts = combo.split('+').map((s) => s.trim()).filter(Boolean);
  if (!parts.length || combo.length > 40) return '잘못된 키입니다.';
  const key = parts[parts.length - 1]!;
  const mods = parts.slice(0, -1);
  if (mods.some((m) => !['Ctrl', 'Alt', 'Shift', 'Super'].includes(m))) return '잘못된 키입니다.';
  if (mods.length === 0 || (mods.length === 1 && mods[0] === 'Shift')) {
    if (!SOLO_OK.test(key)) return '글자·숫자·스페이스 키는 Ctrl이나 Alt와 함께 정하세요. 혼자 쓰려면 F1~F24, `, CapsLock 같은 키를 고르세요.';
  }
  return null;
}

/** 단축키 표기를 사람이 읽기 좋게 */
export function comboLabel(combo: string | null): string {
  if (!combo) return '정하지 않음';
  return combo.replace('Backquote', '`').replace(/Numpad/g, '숫자패드 ');
}

type Listen = (fn: (held: boolean) => void) => Promise<() => void>;

async function tauriListen(fn: (held: boolean) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<boolean>('voice-ptt', (e) => fn(!!e.payload));
}

async function setGlobal(combo: string | null): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('set_ptt_shortcut', { combo });
}

/**
 * 푸시투톡을 켠다. 말하기 방식이 푸시투톡이고 키가 정해졌을 때만 키를 잡는다(설정을 바꾸면 따라간다).
 * onHeld(true/false)로 누름·뗌을 알린다. 끄는 함수를 돌려준다.
 */
export function startPtt(onHeld: (held: boolean) => void, onError: (msg: string) => void = () => {}): () => void {
  let stopped = false;
  let held = false;
  let release: ReturnType<typeof setTimeout> | null = null;
  let combo: string | null = null;
  let unlisten: (() => void) | null = null;
  const set = (on: boolean) => {
    if (release) { clearTimeout(release); release = null; }
    if (on) {
      if (!held) { held = true; onHeld(true); }
      return;
    }
    if (!held) return;
    const ms = getVoicePrefs().pttReleaseMs;
    release = setTimeout(() => { release = null; held = false; onHeld(false); }, ms);
  };
  const want = () => { const p = getVoicePrefs(); return p.talkMode === 'ptt' && p.pttKey && !pttKeyProblem(p.pttKey) ? p.pttKey : null; };

  // 브라우저(앱 안에서만)
  const down = (e: KeyboardEvent) => { if (combo && !e.repeat && comboFromEvent(e) === combo) set(true); };
  const up = (e: KeyboardEvent) => { if (combo && keyName(e.code) === combo.split('+').pop()) set(false); };
  const blur = () => set(false);

  const apply = () => {
    if (stopped) return;
    const next = want();
    if (next === combo) return;
    combo = next;
    set(false);
    if (isTauri) {
      setGlobal(next).catch((e) => {
        combo = null;
        onError(`푸시투톡 키를 켜지 못했습니다: ${String((e as Error)?.message ?? e)}`);
      });
    }
  };
  if (isTauri) {
    const listen: Listen = tauriListen;
    void listen((h) => { if (combo) set(h); }).then((un) => { if (stopped) un(); else unlisten = un; }).catch(() => {});
  } else {
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
  }
  apply();
  const unsub = subscribeVoicePrefs(apply);
  return () => {
    stopped = true;
    unsub();
    if (release) clearTimeout(release);
    unlisten?.();
    if (isTauri) { if (combo) void setGlobal(null).catch(() => {}); }
    else {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    }
    combo = null;
  };
}
