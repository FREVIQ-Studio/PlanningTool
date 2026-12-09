// v0.5.0 HTML 첨부 미리보기.
// - 데스크톱: 별도 출처(ptpreview)에서 자체 CSP로 낸다. 네트워크는 항상 막고, 스크립트는 사용자가 켰을 때만 허용한다.
// - iframe sandbox에는 allow-same-origin을 주지 않는다 → 불투명 출처라 앱 세션·저장소·Tauri API에 닿지 않는다.
// - 브라우저 실행(web:dev): srcdoc + sandbox, 문서 안 CSP 메타로 네트워크·스크립트를 막는다(스크립트 켜기 없음).
// v0.5.4 창 디자인: 앱 테마의 헤더(기획서 제목 + 미리보기/원본 HTML 탭 + 안전 보기 배지 + 아이콘 동작), 거의 전체 크기·최대화,
// 스크롤은 미리보기(또는 원본) 하나만. 미리보기 안 HTML의 색·배경은 건드리지 않는다.
// 창 안의 Ctrl+휠·Ctrl+=/-/0은 앱 배율이 아니라 미리보기 본문 배율만 바꾼다. iframe(다른 출처) 안의 휠은 부모가 받지 못하므로
// Ctrl을 누르는 동안 iframe 위에 투명한 받개를 덮어 휠을 여기서 받는다(초점이 미리보기 안에 있으면 Ctrl 누름을 알 수 없어 동작하지 않는다).
import { useEffect, useId, useRef, useState } from 'react';
import { Code2, Download, ExternalLink, FileCode2, Maximize2, Minimize2, Play, ShieldCheck, TriangleAlert, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from './ui/index';
import './HtmlPreview.css';
import { dropHtmlPreview, isTauri, openHtmlExternal, putHtmlPreview } from '../lib/native';
import { showZoomPop, stepZoom, wheelStepper, zoomKey } from '../v054/zoom';

export const HTML_PREVIEW_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'">`;

// sandbox 값: 스크립트를 켜도 allow-same-origin·allow-popups·allow-forms·allow-top-navigation은 주지 않는다
export const sandboxFor = (scripts: boolean) => (scripts ? 'allow-scripts' : '');

export function srcdocFor(html: string) {
  return HTML_PREVIEW_META + html;
}

function Act({ label, onClick, children, pressed, tone }: { label: string; onClick: () => void; children: React.ReactNode; pressed?: boolean; tone?: 'warn' }) {
  return <button type="button" className={`hp-act${tone ? ` hp-act-${tone}` : ''}`} aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>{children}</button>;
}

export function HtmlPreview({ attId, name, html, docTitle, onClose }: { attId: string; name: string; html: string; docTitle?: string; onClose: () => void }) {
  const [scripts, setScripts] = useState(false);
  const [ask, setAsk] = useState<'scripts' | 'external' | null>(null);
  const [view, setView] = useState<'preview' | 'source'>('preview');
  const [max, setMax] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [ctrl, setCtrl] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const zoomTo = (z: number) => { setZoom(z); showZoomPop(z, '미리보기 '); };
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const step = wheelStepper();
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const dir = step(e.deltaY, e.deltaMode, e.timeStamp);
      if (dir) zoomTo(stepZoom(zoomRef.current, dir));
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Control') setCtrl(e.type === 'keydown');
      if (e.type !== 'keydown') return;
      const k = zoomKey(e);
      if (!k) return;
      e.preventDefault();
      zoomTo(k === 'reset' ? 1 : stepZoom(zoomRef.current, k === 'in' ? 1 : -1));
    };
    const off = () => setCtrl(false);
    dialog.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', off);
    return () => {
      dialog.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
      window.removeEventListener('blur', off);
    };
  }, []);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.showModal) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    if (!isTauri) return;
    const token = crypto.randomUUID();
    let alive = true;
    putHtmlPreview(token, html, scripts).then((u) => { if (alive) setSrc(u); }).catch((e) => setError(String((e as Error)?.message ?? e)));
    return () => { alive = false; void dropHtmlPreview(token); };
  }, [html, scripts]);

  const download = () => {
    const u = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = u; a.download = name || 'attachment.html'; a.click();
    setTimeout(() => URL.revokeObjectURL(u), 10_000);
  };
  const title = docTitle || name;

  return <dialog ref={ref} aria-labelledby={titleId} className={`hp-dialog${max ? ' hp-max' : ''}`}
    // Esc: 확인 띠가 열려 있으면 그것만 닫고, 아니면 창을 닫는다
    onCancel={(event) => { event.preventDefault(); if (ask) setAsk(null); else onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) {
      const b = event.currentTarget.getBoundingClientRect();
      if (event.clientX < b.left || event.clientX > b.right || event.clientY < b.top || event.clientY > b.bottom) onClose();
    } }}>
    <header className="hp-head">
      <FileCode2 size={18} className="hp-icon" aria-hidden />
      <div className="hp-titles">
        <h3 id={titleId} className="hp-title" title={title}>{title}</h3>
        {docTitle && <span className="hp-sub" title={name}>{name}</span>}
      </div>
      <div className="hp-tabs" role="tablist" aria-label="보기">
        <button type="button" role="tab" aria-selected={view === 'preview'} onClick={() => setView('preview')}>미리보기</button>
        <button type="button" role="tab" aria-selected={view === 'source'} onClick={() => setView('source')}><Code2 size={13} aria-hidden /> 원본 HTML</button>
      </div>
      {scripts
        ? <span className="hp-badge hp-badge-warn" title="스크립트가 실행 중입니다. 외부 네트워크 연결은 계속 막혀 있습니다."><TriangleAlert size={13} aria-hidden /> 스크립트 실행 중</span>
        : <span className="hp-badge hp-badge-ok" title="스크립트와 외부 연결을 막은 안전 보기입니다."><ShieldCheck size={13} aria-hidden /> 안전 보기</span>}
      <div className="hp-acts">
        {!scripts && isTauri && <Act label="스크립트 실행" onClick={() => setAsk('scripts')} tone="warn"><Play size={16} aria-hidden /></Act>}
        <Act label="다운로드" onClick={download}><Download size={16} aria-hidden /></Act>
        <Act label="외부 브라우저로 열기" onClick={() => setAsk('external')}><ExternalLink size={16} aria-hidden /></Act>
        <span className="hp-zoom" role="group" aria-label="미리보기 배율">
          <Act label="축소 (Ctrl+-)" onClick={() => zoomTo(stepZoom(zoom, -1))}><ZoomOut size={15} aria-hidden /></Act>
          <button type="button" className="hp-zoom-val" title="배율 초기화 (Ctrl+0)" aria-label={`배율 ${Math.round(zoom * 100)}%, 누르면 100%로`} onClick={() => zoomTo(1)}>{Math.round(zoom * 100)}%</button>
          <Act label="확대 (Ctrl+=)" onClick={() => zoomTo(stepZoom(zoom, 1))}><ZoomIn size={15} aria-hidden /></Act>
        </span>
        <span className="hp-sep" aria-hidden />
        <Act label={max ? '창 크기 되돌리기' : '최대화'} onClick={() => setMax(!max)} pressed={max}>{max ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}</Act>
        <span className="hp-sep" aria-hidden />
        <Act label="닫기 (Esc)" onClick={onClose}><X size={18} aria-hidden /></Act>
      </div>
    </header>
    {error && <p className="hp-strip hp-strip-err" role="alert">{error}</p>}
    {ask === 'scripts' && <div className="hp-strip" role="alertdialog" aria-label="스크립트 실행 확인">
      <TriangleAlert size={16} aria-hidden />
      <p>이 HTML의 스크립트를 실행합니다. 미리보기는 앱과 분리돼 있고 외부 네트워크 연결은 계속 막혀 있습니다. 믿을 수 있는 파일일 때만 실행하세요.</p>
      <Button variant="primary" onClick={() => { setScripts(true); setAsk(null); setView('preview'); }}>실행</Button>
      <Button onClick={() => setAsk(null)}>취소</Button>
    </div>}
    {ask === 'external' && <div className="hp-strip" role="alertdialog" aria-label="외부 브라우저 열기 확인">
      <TriangleAlert size={16} aria-hidden />
      <p>외부 브라우저에서는 스크립트와 네트워크가 제한 없이 동작합니다. 믿을 수 있는 파일일 때만 여세요.</p>
      <Button variant="primary" onClick={() => { setAsk(null); openHtmlExternal(attId, html, name).catch((e) => setError(String((e as Error)?.message ?? e))); }}>열기</Button>
      <Button onClick={() => setAsk(null)}>취소</Button>
    </div>}
    <div className="hp-body" style={{ '--hp-zoom': zoom } as React.CSSProperties}>
      {ctrl && view === 'preview' && <div className="hp-zoom-catch" aria-hidden />}
      {view === 'source'
        ? <pre className="hp-source" tabIndex={0} aria-label={`${name} 원본 HTML`}><code>{html}</code></pre>
        : isTauri
          ? (src && <iframe key={src} className="html-preview-frame" title={`${name} 미리보기`} src={src} sandbox={sandboxFor(scripts)} referrerPolicy="no-referrer" allow="" />)
          : <iframe className="html-preview-frame" title={`${name} 미리보기`} srcDoc={srcdocFor(html)} sandbox={sandboxFor(false)} referrerPolicy="no-referrer" allow="" />}
    </div>
  </dialog>;
}
