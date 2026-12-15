// 통화 창 내용(0.7.1, 0.7.2 고도화). 수신 창과 플로팅 막대(펼침·접힘).
// 0.7.2
// - 머리(이름 자리)나 접힌 막대를 두 번 누르면 Folio 본 창의 그 통화·채널로 간다. 끌면 창이 옮겨진다.
// - 화면 공유 미리보기: 누르면 통화 창 안에서 크게 보고, 두 번 누르거나 단추를 누르면 전체화면, 팝업창 단추로 따로 뜬 창에서 본다.
// - 톱니: 빠른 설정(마이크·스피커 장치와 음량) → "전체 설정"은 Folio 설정의 음성·비디오로 간다.
// - 마이크·헤드셋 단추를 오른쪽 클릭하거나 길게 누르면 입력·출력 음량 막대가 열린다. 참여자를 오른쪽 클릭하면 그 사람 음량.
// - 신호 아이콘에 마우스를 올리면 연결 품질(지연 시간)이 보인다.
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  ChevronDown, ChevronUp, ExternalLink, Eye, HeadphoneOff, Headphones, Maximize, Maximize2, Mic, MicOff, Minimize2, MonitorUp, Phone, PhoneOff, PictureInPicture2, Settings2, Signal,
} from 'lucide-react';
import { latencyLevel, latencyText, type AudioPatch, type CallAction, type CallPerson, type CallScreen, type CallWindowView } from '../chat/calls';
import { useClickOrDouble } from '../voice/useClickOrDouble';
import { presetSpec, SHARE_PRESETS } from '../voice/shareQuality';

const MAX_PEOPLE = 6;
const LONG_PRESS_MS = 500;

function initial(name: string): string {
  return [...name.trim()][0] ?? '?';
}

/** 이름으로 정하는 아바타 색(같은 사람은 늘 같은 색) */
function hue(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

function Elapsed({ since }: { since: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  if (since === null) return null;
  return <span className="cw-time">{fmtElapsed(now - since)}</span>;
}

function Avatar({ p, size = 28 }: { p: CallPerson; size?: number }) {
  return <span className={`cw-avatar${p.speaking ? ' cw-speaking' : ''}`} style={{ width: size, height: size, ['--cw-h' as string]: hue(p.id) }}
    title={`${p.name}${p.me ? ' (나)' : ''}${p.speaking ? ' · 말하는 중' : ''}`} aria-hidden="true">{initial(p.name)}</span>;
}

function Btn({ label, onClick, on, danger, ok, disabled, children, onContextMenu, onPointerDown, onPointerUp, hint }: {
  label: string; onClick: () => void; on?: boolean; danger?: boolean; ok?: boolean; disabled?: boolean; children: ReactNode;
  onContextMenu?: (e: ReactMouseEvent) => void; onPointerDown?: (e: ReactPointerEvent) => void; onPointerUp?: () => void; hint?: string;
}) {
  const cls = `cw-btn${on ? ' cw-on' : ''}${danger ? ' cw-danger' : ''}${ok ? ' cw-ok' : ''}`;
  return <button type="button" className={cls} aria-label={label} title={hint ? `${label} (${hint})` : label} aria-pressed={on} disabled={disabled}
    onClick={onClick} onContextMenu={onContextMenu} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerLeave={onPointerUp}>{children}</button>;
}

/** 오른쪽 클릭·길게 누르기로 여는 단추. 길게 눌렀으면 그 뒤 클릭은 무시한다 */
function useHold(open: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const stop = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  useEffect(() => stop, []);
  return {
    onContextMenu: (e: ReactMouseEvent) => { e.preventDefault(); open(); },
    onPointerDown: (e: ReactPointerEvent) => {
      held.current = false;
      if (e.button !== 0) return;
      stop();
      timer.current = setTimeout(() => { held.current = true; open(); }, LONG_PRESS_MS);
    },
    onPointerUp: stop,
    /** 클릭을 처리할지(길게 누른 뒤의 클릭이면 false) */
    click: () => { const h = held.current; held.current = false; return !h; },
  };
}

function Slider({ label, text = label, value, onChange, disabled }: { label: string; /** 보이는 글자(label은 접근성 이름) */ text?: string; value: number; onChange: (v: number) => void; disabled?: boolean }) {
  return <label className="cw-slider">
    <span>{text}</span>
    <input type="range" min={0} max={200} step={5} value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} />
    <output>{value}%</output>
  </label>;
}

type Panel = null | 'input' | 'output' | 'settings' | 'share' | { user: string };

/** 끌기: 단추·입력·그림이 아닌 자리에서 왼쪽 버튼을 누르면 창을 옮긴다. 두 번 누르기는 onOpen */
function dragProps(drag: (() => void) | undefined, onOpen: () => void) {
  return {
    onMouseDown: (e: ReactMouseEvent) => {
      if (e.button !== 0 || e.detail > 1) return;
      if ((e.target as HTMLElement).closest('button, input, select, label, .cw-shot')) return;
      drag?.();
    },
    onDoubleClick: (e: ReactMouseEvent) => {
      if ((e.target as HTMLElement).closest('button, input, select, label, .cw-shot')) return;
      onOpen();
    },
  };
}

/** 작은 미리보기: 누르면 크게, 두 번 누르면 전체화면 */
function Thumb({ s, url, onWatch, send }: { s: CallScreen; url: string | undefined; onWatch: () => void; send: (a: CallAction) => void }) {
  const click = useClickOrDouble(onWatch, () => send({ type: 'fullscreen', id: s.id }));
  const name = <span className="cw-thumb-name">{s.name}{s.local ? ' (나)' : ''}</span>;
  if (s.stopped) {
    return <button type="button" className="cw-thumb" aria-label={`${s.name}의 화면 다시 보기`} title="다시 보기" onClick={() => send({ type: 'resume', id: s.id })}>
      <span className="cw-shot cw-shot-wait"><Eye size={16} aria-hidden="true" /></span>{name}
    </button>;
  }
  return <button type="button" className="cw-thumb" aria-label={`${s.name}의 화면 크게 보기`} title="누르면 크게, 두 번 누르면 전체화면" {...click}>
    {url ? <img className="cw-shot" src={url} alt="" draggable={false} /> : <span className="cw-shot cw-shot-wait" />}
    {name}
    <Maximize2 size={12} className="cw-thumb-zoom" aria-hidden="true" />
  </button>;
}

export function CallCard({ view, send, frames = {}, drag }: {
  view: CallWindowView;
  send: (a: CallAction) => void;
  /** 화면 공유 그림(화면 id → JPEG data URL) */
  frames?: Record<string, string>;
  /** 창 끌기 시작(Tauri startDragging). 시험에서는 없다 */
  drag?: () => void;
}) {
  const [panel, setPanel] = useState<Panel>(null);
  const [big, setBig] = useState<string | null>(null);
  const toggle = (p: Exclude<Panel, null>) => setPanel((cur) => (JSON.stringify(cur) === JSON.stringify(p) ? null : p));
  const mic = useHold(() => toggle('input'));
  const head = useHold(() => toggle('output'));
  const audio = (patch: AudioPatch) => send({ type: 'audio', patch });
  const open = () => send({ type: 'open' });

  // 크게 보던 화면이 끝나면 작게
  const bigGone = big !== null && !view.screens.some((s) => s.id === big && !s.stopped);
  useEffect(() => {
    if (bigGone) { setBig(null); send({ type: 'watch', id: null }); }
  }, [bigGone, send]);
  const watch = (id: string | null) => { setBig(id); send({ type: 'watch', id }); };

  if (view.mode === 'incoming' && view.channelId !== null) {
    const ch = view.channelId;
    const caller = view.people[0];
    return <section className="cw-card cw-incoming" aria-label={`${view.title} 수신 통화`} role="alertdialog" {...dragProps(drag, open)}>
      <div className="cw-ring-wrap">
        {caller && <Avatar p={caller} size={48} />}
        <span className="cw-ring-pulse" aria-hidden="true" />
      </div>
      <div className="cw-incoming-text">
        <strong className="cw-title">{view.title}</strong>
        <span className="cw-status">{view.status}{view.groupSize > 2 ? ` · ${view.groupSize}명` : ''}</span>
      </div>
      <div className="cw-incoming-actions">
        <Btn label="거절" danger disabled={view.busy} onClick={() => send({ type: 'decline', channelId: ch })}><PhoneOff size={18} /></Btn>
        <Btn label="받기" ok disabled={view.busy} onClick={() => send({ type: 'answer', channelId: ch })}><Phone size={18} /></Btn>
      </div>
    </section>;
  }
  if (view.mode !== 'float') return null;

  const talking = view.people.filter((p) => p.speaking);
  const level = latencyLevel(view.latencyMs);
  const signal = <span className={`cw-signal cw-signal-${level}`} title={latencyText(view.latencyMs)} aria-label={latencyText(view.latencyMs)} role="img"><Signal size={13} /></span>;

  if (view.collapsed) {
    return <section className="cw-card cw-pill" aria-label={`${view.title} 통화 막대(접힘)`} {...dragProps(drag, open)} title="두 번 누르면 Folio에서 엽니다">
      <span className={`cw-dot${talking.length ? ' cw-dot-live' : ''}`} aria-hidden="true" />
      <span className="cw-pill-text">
        <strong className="cw-title">{view.title}</strong>
        <span className="cw-status">{talking.length ? `${talking.map((p) => p.name).join(', ')} 말하는 중` : view.status}</span>
      </span>
      <Elapsed since={view.since} />
      <Btn label={view.muted ? '마이크 켜기' : '마이크 끄기'} on={view.muted} onClick={() => send({ type: 'mute' })}>{view.muted ? <MicOff size={15} /> : <Mic size={15} />}</Btn>
      <Btn label={view.kind === 'call' ? '통화 끊기' : '나가기'} danger onClick={() => send({ type: 'hangup' })}><PhoneOff size={15} /></Btn>
      <Btn label="펼치기" onClick={() => send({ type: 'collapse' })}><ChevronDown size={15} /></Btn>
    </section>;
  }

  const shown = view.people.slice(0, MAX_PEOPLE);
  const more = view.people.length - shown.length;
  const bigShot = big ? view.screens.find((s) => s.id === big) : undefined;
  const userPanel = panel && typeof panel === 'object' ? view.people.find((p) => p.id === panel.user) : undefined;
  const a = view.audio;
  return <section className={`cw-card cw-float${bigShot ? ' cw-wide' : ''}`} aria-label={`${view.title} 통화 막대`}>
    <header className="cw-head" {...dragProps(drag, open)} title="두 번 누르면 Folio에서 엽니다">
      <span className={`cw-dot${talking.length ? ' cw-dot-live' : ''}`} aria-hidden="true" />
      <span className="cw-head-text">
        <strong className="cw-title">{view.title}</strong>
        <span className="cw-status">{view.status}{view.since !== null && <> · <Elapsed since={view.since} /></>}</span>
      </span>
      {signal}
      <Btn label="빠른 설정" on={panel === 'settings'} onClick={() => toggle('settings')}><Settings2 size={14} /></Btn>
      <Btn label="접기" onClick={() => send({ type: 'collapse' })}><ChevronUp size={14} /></Btn>
    </header>

    {panel === 'settings' && <div className="cw-panel" role="group" aria-label="빠른 설정">
      <label className="cw-field"><span>마이크</span>
        <select value={a.inputDeviceId} onChange={(e) => audio({ inputDeviceId: e.target.value })} aria-label="마이크 장치">
          <option value="">Windows 기본</option>
          {a.inputs.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
        </select>
      </label>
      <Slider label="마이크 음량" value={a.inputVolume} onChange={(v) => audio({ inputVolume: v })} />
      <label className="cw-field"><span>스피커</span>
        <select value={a.outputDeviceId} onChange={(e) => audio({ outputDeviceId: e.target.value })} aria-label="스피커 장치">
          <option value="">Windows 기본</option>
          {a.outputs.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
        </select>
      </label>
      <Slider label="헤드셋 음량" value={a.outputVolume} onChange={(v) => audio({ outputVolume: v })} />
      <label className="cw-pref">
        <input type="checkbox" checked={view.hideWhenFocused} onChange={() => send({ type: 'hideWhenFocused' })} />
        <span>Folio 창이 앞에 있으면 숨기기</span>
      </label>
      <button type="button" className="cw-link" onClick={() => send({ type: 'settings' })}>전체 음성·비디오 설정 열기</button>
    </div>}

    {view.screens.length > 0 && (bigShot
      ? <figure className="cw-screen-big" aria-label={`${bigShot.name}의 화면(크게)`}>
        {frames[bigShot.id] ? <img className="cw-shot" src={frames[bigShot.id]} alt={`${bigShot.name}의 화면`} title="두 번 누르면 전체화면" draggable={false} onDoubleClick={() => send({ type: 'fullscreen', id: bigShot.id })} /> : <div className="cw-shot cw-shot-wait">화면을 불러오는 중…</div>}
        <figcaption>
          <span>{bigShot.name}{bigShot.local ? ' (내 화면)' : ''}</span>
          <Btn label="작게 보기" onClick={() => watch(null)}><Minimize2 size={14} /></Btn>
          <Btn label="팝업창으로 빼기" onClick={() => send({ type: 'popout', id: bigShot.id })}><PictureInPicture2 size={14} /></Btn>
          <Btn label="전체화면" onClick={() => send({ type: 'fullscreen', id: bigShot.id })}><Maximize size={14} /></Btn>
        </figcaption>
      </figure>
      : <ul className="cw-screens" aria-label="화면 공유">
        {view.screens.map((s) => <li key={s.id}><Thumb s={s} url={frames[s.id]} onWatch={() => watch(s.id)} send={send} /></li>)}
      </ul>)}

    {shown.length > 0 && <ul className="cw-people" aria-label="참여자">
      {shown.map((p) => <li key={p.id} className={p.speaking ? 'cw-speaking-row' : ''}
        onContextMenu={p.me ? undefined : (e) => { e.preventDefault(); toggle({ user: p.id }); }}
        title={p.me ? undefined : '오른쪽 클릭: 이 사람 음량'}>
        <Avatar p={p} /><span className="cw-name">{p.name}{p.me ? ' (나)' : ''}</span>
        {p.sharing && <MonitorUp size={12} aria-label="화면 공유 중" className="cw-share-mark" />}
        {p.deafened ? <HeadphoneOff size={12} aria-label="헤드셋 끔" className="cw-off-mark" /> : p.micOff && <MicOff size={12} aria-label="마이크 끔" className="cw-off-mark" />}
        {!p.me && p.userMuted && <span className="cw-vol-mark" title="나에게만 음소거">음소거</span>}
        {!p.me && !p.userMuted && p.volume !== undefined && p.volume !== 100 && <span className="cw-vol-mark">{p.volume}%</span>}
      </li>)}
      {more > 0 && <li className="cw-more">외 {more}명</li>}
    </ul>}

    {userPanel && <div className="cw-panel" role="group" aria-label={`${userPanel.name} 음량`}>
      <strong className="cw-panel-name">{userPanel.name}</strong>
      <Slider label={`${userPanel.name} 목소리 음량`} text="목소리" value={userPanel.volume ?? 100} disabled={userPanel.userMuted} onChange={(v) => send({ type: 'userVolume', userId: userPanel.id, volume: v })} />
      {userPanel.stream && <Slider label={`${userPanel.name} 공유 소리 음량`} text="공유 소리" value={userPanel.stream.muted ? 0 : userPanel.stream.volume} disabled={userPanel.userMuted}
        onChange={(v) => send({ type: 'streamVolume', userId: userPanel.id, volume: v, muted: false })} />}
      <label className="cw-pref">
        <input type="checkbox" checked={!!userPanel.userMuted} onChange={(e) => send({ type: 'userVolume', userId: userPanel.id, muted: e.target.checked })} />
        <span>나에게만 음소거</span>
      </label>
    </div>}
    {panel === 'input' && <div className="cw-panel" role="group" aria-label="마이크 음량"><Slider label="마이크 음량" value={a.inputVolume} onChange={(v) => audio({ inputVolume: v })} /></div>}
    {panel === 'output' && <div className="cw-panel" role="group" aria-label="헤드셋 음량"><Slider label="헤드셋 음량" value={a.outputVolume} onChange={(v) => audio({ outputVolume: v })} /></div>}

    {panel === 'share' && !view.screen.on && <div className="cw-panel cw-quality" role="group" aria-label="화면 공유 화질">
      {SHARE_PRESETS.map((p) => <button key={p.id} type="button" aria-pressed={p.id === view.screen.quality} title={presetSpec(p)}
        onClick={() => { setPanel(null); send({ type: 'screen', quality: p.id }); }}><span>{p.label}</span><small>{p.hint}</small></button>)}
    </div>}

    <footer className="cw-controls">
      <Btn label={view.muted ? '마이크 켜기' : '마이크 끄기'} on={view.muted} hint="오른쪽 클릭: 음량"
        onClick={() => { if (mic.click()) send({ type: 'mute' }); }} onContextMenu={mic.onContextMenu} onPointerDown={mic.onPointerDown} onPointerUp={mic.onPointerUp}>
        {view.muted ? <MicOff size={17} /> : <Mic size={17} />}</Btn>
      <Btn label={view.deafened ? '헤드셋 켜기' : '헤드셋 끄기'} on={view.deafened} hint="오른쪽 클릭: 음량"
        onClick={() => { if (head.click()) send({ type: 'deafen' }); }} onContextMenu={head.onContextMenu} onPointerDown={head.onPointerDown} onPointerUp={head.onPointerUp}>
        {view.deafened ? <HeadphoneOff size={17} /> : <Headphones size={17} />}</Btn>
      {view.screen.available && <Btn label={view.screen.on ? '화면 공유 멈추기' : '화면 공유'} on={view.screen.on} onClick={() => { if (view.screen.on) send({ type: 'screen' }); else toggle('share'); }}><MonitorUp size={17} /></Btn>}
      <Btn label="Folio 열기" onClick={open}><ExternalLink size={17} /></Btn>
      <Btn label={view.kind === 'call' ? '통화 끊기' : '나가기'} danger onClick={() => send({ type: 'hangup' })}><PhoneOff size={17} /></Btn>
    </footer>
  </section>;
}
