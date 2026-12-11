// 통화 창 내용(0.7.1). 수신 창과 플로팅 막대(펼침·접힘). 창 테두리가 없으므로 data-tauri-drag-region 자리를 끌어 옮긴다.
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, HeadphoneOff, Headphones, Mic, MicOff, MonitorUp, Phone, PhoneOff, Settings2 } from 'lucide-react';
import type { CallAction, CallPerson, CallWindowView } from '../chat/calls';

const MAX_PEOPLE = 6;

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

function Btn({ label, onClick, on, danger, ok, disabled, children }: {
  label: string; onClick: () => void; on?: boolean; danger?: boolean; ok?: boolean; disabled?: boolean; children: React.ReactNode;
}) {
  const cls = `cw-btn${on ? ' cw-on' : ''}${danger ? ' cw-danger' : ''}${ok ? ' cw-ok' : ''}`;
  return <button type="button" className={cls} aria-label={label} title={label} aria-pressed={on} disabled={disabled} onClick={onClick}>{children}</button>;
}

export function CallCard({ view, send }: { view: CallWindowView; send: (a: CallAction) => void }) {
  const [menu, setMenu] = useState(false);
  if (view.mode === 'incoming' && view.channelId !== null) {
    const ch = view.channelId;
    const caller = view.people[0];
    return <section className="cw-card cw-incoming" aria-label={`${view.title} 수신 통화`} role="alertdialog" data-tauri-drag-region>
      <div className="cw-ring-wrap" data-tauri-drag-region>
        {caller && <Avatar p={caller} size={48} />}
        <span className="cw-ring-pulse" aria-hidden="true" />
      </div>
      <div className="cw-incoming-text" data-tauri-drag-region>
        <strong className="cw-title" data-tauri-drag-region>{view.title}</strong>
        <span className="cw-status" data-tauri-drag-region>{view.status}{view.groupSize > 2 ? ` · ${view.groupSize}명` : ''}</span>
      </div>
      <div className="cw-incoming-actions">
        <Btn label="거절" danger disabled={view.busy} onClick={() => send({ type: 'decline', channelId: ch })}><PhoneOff size={18} /></Btn>
        <Btn label="받기" ok disabled={view.busy} onClick={() => send({ type: 'answer', channelId: ch })}><Phone size={18} /></Btn>
      </div>
    </section>;
  }
  if (view.mode !== 'float') return null;

  const talking = view.people.filter((p) => p.speaking);
  if (view.collapsed) {
    return <section className="cw-card cw-pill" aria-label={`${view.title} 통화 막대(접힘)`} data-tauri-drag-region>
      <span className={`cw-dot${talking.length ? ' cw-dot-live' : ''}`} aria-hidden="true" />
      <span className="cw-pill-text" data-tauri-drag-region>
        <strong className="cw-title" data-tauri-drag-region>{view.title}</strong>
        <span className="cw-status" data-tauri-drag-region>{talking.length ? `${talking.map((p) => p.name).join(', ')} 말하는 중` : view.status}</span>
      </span>
      <Elapsed since={view.since} />
      <Btn label={view.muted ? '마이크 켜기' : '마이크 끄기'} on={view.muted} onClick={() => send({ type: 'mute' })}>{view.muted ? <MicOff size={15} /> : <Mic size={15} />}</Btn>
      <Btn label={view.kind === 'call' ? '통화 끊기' : '나가기'} danger onClick={() => send({ type: 'hangup' })}><PhoneOff size={15} /></Btn>
      <Btn label="펼치기" onClick={() => send({ type: 'collapse' })}><ChevronDown size={15} /></Btn>
    </section>;
  }

  const shown = view.people.slice(0, MAX_PEOPLE);
  const more = view.people.length - shown.length;
  return <section className="cw-card cw-float" aria-label={`${view.title} 통화 막대`}>
    <header className="cw-head" data-tauri-drag-region>
      <span className={`cw-dot${talking.length ? ' cw-dot-live' : ''}`} aria-hidden="true" />
      <span className="cw-head-text" data-tauri-drag-region>
        <strong className="cw-title" data-tauri-drag-region>{view.title}</strong>
        <span className="cw-status" data-tauri-drag-region>{view.status}{view.since !== null && <> · <Elapsed since={view.since} /></>}</span>
      </span>
      <Btn label="설정" on={menu} onClick={() => setMenu((m) => !m)}><Settings2 size={14} /></Btn>
      <Btn label="접기" onClick={() => send({ type: 'collapse' })}><ChevronUp size={14} /></Btn>
    </header>
    {menu && <label className="cw-pref">
      <input type="checkbox" checked={view.hideWhenFocused} onChange={() => send({ type: 'hideWhenFocused' })} />
      <span>Folio 창이 앞에 있으면 숨기기</span>
    </label>}
    {shown.length > 0 && <ul className="cw-people" aria-label="참여자">
      {shown.map((p) => <li key={p.id} className={p.speaking ? 'cw-speaking-row' : ''}>
        <Avatar p={p} /><span className="cw-name">{p.name}{p.me ? ' (나)' : ''}</span>
      </li>)}
      {more > 0 && <li className="cw-more">외 {more}명</li>}
    </ul>}
    <footer className="cw-controls">
      <Btn label={view.muted ? '마이크 켜기' : '마이크 끄기'} on={view.muted} onClick={() => send({ type: 'mute' })}>{view.muted ? <MicOff size={17} /> : <Mic size={17} />}</Btn>
      <Btn label={view.deafened ? '헤드셋 켜기' : '헤드셋 끄기'} on={view.deafened} onClick={() => send({ type: 'deafen' })}>{view.deafened ? <HeadphoneOff size={17} /> : <Headphones size={17} />}</Btn>
      {view.screen.available && <Btn label={view.screen.on ? '화면 공유 멈추기' : '화면 공유'} on={view.screen.on} onClick={() => send({ type: 'screen' })}><MonitorUp size={17} /></Btn>}
      <Btn label="Folio 열기" onClick={() => send({ type: 'open' })}><ExternalLink size={17} /></Btn>
      <Btn label={view.kind === 'call' ? '통화 끊기' : '나가기'} danger onClick={() => send({ type: 'hangup' })}><PhoneOff size={17} /></Btn>
    </footer>
  </section>;
}
