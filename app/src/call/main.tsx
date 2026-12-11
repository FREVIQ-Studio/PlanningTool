// Folio 통화 창(call.html, 0.7.1). 항상 위에 떠 있는 작은 창 하나로 두 가지를 보인다.
// - 수신 창: 누가 전화를 걸었는지, 받기·거절. 벨은 Rust(call_ring)가 낸다.
// - 플로팅 막대: 방·상대 이름, 참여자와 말하는 사람, 마이크·헤드셋·화면 공유·나가기·Folio 열기. 접기·펼치기.
// 무엇을 보일지는 본 창(CallHost)이 call://state로 보내고, 버튼은 call://action으로 본 창에 돌려준다.
// 창 크기는 내용에 맞춰 Rust에 알리고(call_window_size), 끌어서 옮긴 자리는 Rust가 기억한다(call_window_save_pos).
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { CALL_ACTION_EVENT, CALL_STATE_EVENT, hiddenView, DEFAULT_FLOAT, type CallAction, type CallWindowView } from '../chat/calls';
import { CallCard } from './CallCard';
import '../styles/tokens.css';
import './call.css';

// 앱과 같은 테마(밝기). (E) 테마(#40)가 들어오면 알림 창처럼 startTheme() 한 줄로 바꾼다
function applyTheme() {
  let saved: string | null = null;
  try { saved = localStorage.getItem('ui-theme'); } catch { /* 기본 */ }
  const dark = saved === 'dark' || (saved !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
applyTheme();
window.addEventListener('storage', (e) => { if (e.key === 'ui-theme') applyTheme(); });

const send = (a: CallAction) => { void emitTo('main', CALL_ACTION_EVENT, a).catch(() => {}); };

function App() {
  const [view, setView] = useState<CallWindowView>(() => hiddenView(DEFAULT_FLOAT));
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    void listen<CallWindowView>(CALL_STATE_EVENT, (e) => setView(e.payload)).then((u) => {
      if (gone) u(); else off = u;
      send({ type: 'hello' });
    });
    return () => { gone = true; off?.(); };
  }, []);

  // 옮긴 자리 기억(끌기가 끝나고 잠깐 뒤 한 번)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    let off: (() => void) | null = null;
    void getCurrentWindow().onMoved(() => {
      if (t) clearTimeout(t);
      t = setTimeout(() => { void invoke('call_window_save_pos').catch(() => {}); }, 400);
    }).then((u) => { off = u; }).catch(() => {});
    return () => { if (t) clearTimeout(t); off?.(); };
  }, []);

  // 내용 크기를 창 크기로
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) void invoke('call_window_size', { width: Math.ceil(r.width), height: Math.ceil(r.height) }).catch(() => {});
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return <div ref={root} className="cw-root">
    {view.mode !== 'none' && <CallCard view={view} send={send} />}
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
