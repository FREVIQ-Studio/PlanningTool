// Folio 통화 창(call.html, 0.7.1). 항상 위에 떠 있는 작은 창 하나로 두 가지를 보인다.
// - 수신 창: 누가 전화를 걸었는지, 받기·거절. 벨은 Rust(call_ring)가 낸다.
// - 플로팅 막대: 방·상대 이름, 참여자와 말하는 사람, 마이크·헤드셋·화면 공유·나가기·Folio 열기. 접기·펼치기.
// - 0.7.2: 화면 공유 미리보기(call://frame 그림), 빠른 설정, 음량 막대, 두 번 누르면 Folio에서 열기.
// 무엇을 보일지는 본 창(CallHost)이 call://state로 보내고, 버튼은 call://action으로 본 창에 돌려준다.
// 창 크기는 내용에 맞춰 Rust에 알리고(call_window_size), 끌어서 옮긴 자리는 Rust가 기억한다(call_window_save_pos).
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { CALL_ACTION_EVENT, CALL_FRAME_EVENT, CALL_STATE_EVENT, hiddenView, DEFAULT_FLOAT, type CallAction, type CallFrame, type CallWindowView } from '../chat/calls';
import { CallCard } from './CallCard';
import '../styles/tokens.css';
import { startTheme } from '../theme/store';
import './call.css';

// 앱과 같은 테마(알림 창과 같은 방식: 저장된 테마를 적용하고 다른 창에서 바꾸면 따라간다)
startTheme();

const send = (a: CallAction) => { void emitTo('main', CALL_ACTION_EVENT, a).catch(() => {}); };
/** 테두리 없는 창 끌기(0.7.2: data-tauri-drag-region 대신 직접. 두 번 누르기를 우리가 쓴다) */
const drag = () => { void getCurrentWindow().startDragging().catch(() => {}); };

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

  // 화면 공유 그림(본 창이 보낸다). 없어진 화면의 그림은 버린다
  const [frames, setFrames] = useState<Record<string, string>>({});
  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    void listen<CallFrame>(CALL_FRAME_EVENT, (e) => {
      const f = e.payload;
      if (typeof f?.id === 'string' && typeof f.url === 'string' && f.url.startsWith('data:image/jpeg')) setFrames((m) => ({ ...m, [f.id]: f.url }));
    }).then((u) => { if (gone) u(); else off = u; });
    return () => { gone = true; off?.(); };
  }, []);
  const screenIds = view.screens.map((s) => s.id).join('|');
  useEffect(() => {
    setFrames((m) => {
      const keep = new Set(screenIds.split('|'));
      const next = Object.fromEntries(Object.entries(m).filter(([k]) => keep.has(k)));
      return Object.keys(next).length === Object.keys(m).length ? m : next;
    });
  }, [screenIds]);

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
    {view.mode !== 'none' && <CallCard view={view} send={send} frames={frames} drag={drag} />}
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
