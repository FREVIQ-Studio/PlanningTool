// v0.5.0 HTML 첨부 미리보기.
// - 데스크톱: 별도 출처(ptpreview)에서 자체 CSP로 낸다. 네트워크는 항상 막고, 스크립트는 사용자가 켰을 때만 허용한다.
// - iframe sandbox에는 allow-same-origin을 주지 않는다 → 불투명 출처라 앱 세션·저장소·Tauri API에 닿지 않는다.
// - 브라우저 실행(web:dev): srcdoc + sandbox, 문서 안 CSP 메타로 네트워크·스크립트를 막는다(스크립트 켜기 없음).
import { useEffect, useState } from 'react';
import { Button, Dialog } from './ui/index';
import './HtmlPreview.css';
import { dropHtmlPreview, isTauri, openHtmlExternal, putHtmlPreview } from '../lib/native';

export const HTML_PREVIEW_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'">`;

// sandbox 값: 스크립트를 켜도 allow-same-origin·allow-popups·allow-forms·allow-top-navigation은 주지 않는다
export const sandboxFor = (scripts: boolean) => (scripts ? 'allow-scripts' : '');

export function srcdocFor(html: string) {
  return HTML_PREVIEW_META + html;
}

export function HtmlPreview({ attId, name, html, onClose }: { attId: string; name: string; html: string; onClose: () => void }) {
  const [scripts, setScripts] = useState(false);
  const [askScripts, setAskScripts] = useState(false);
  const [askExternal, setAskExternal] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState('');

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

  return <Dialog title={`HTML 미리보기 · ${name}`} onClose={onClose} wide footer={<>
    <small className="muted html-preview-note">
      {scripts ? '스크립트 실행 중 · 외부 네트워크는 막혀 있습니다' : '스크립트·외부 연결을 막은 안전 보기입니다'}
    </small>
    {!scripts && isTauri && <Button onClick={() => setAskScripts(true)}>스크립트 실행</Button>}
    <Button onClick={download}>다운로드</Button>
    <Button onClick={() => setAskExternal(true)}>외부 브라우저로 열기</Button>
    <Button variant="primary" onClick={onClose}>닫기</Button>
  </>}>
    {error && <p className="error">{error}</p>}
    {askScripts && <div className="html-preview-confirm" role="alertdialog" aria-label="스크립트 실행 확인">
      <p>이 HTML의 스크립트를 실행합니다. 미리보기는 앱과 분리돼 있고 외부 네트워크 연결은 계속 막혀 있습니다. 믿을 수 있는 파일일 때만 실행하세요.</p>
      <Button variant="primary" onClick={() => { setScripts(true); setAskScripts(false); }}>실행</Button>
      <Button onClick={() => setAskScripts(false)}>취소</Button>
    </div>}
    {askExternal && <div className="html-preview-confirm" role="alertdialog" aria-label="외부 브라우저 열기 확인">
      <p>외부 브라우저에서는 스크립트와 네트워크가 제한 없이 동작합니다. 믿을 수 있는 파일일 때만 여세요.</p>
      <Button variant="primary" onClick={() => { setAskExternal(false); openHtmlExternal(attId, html, name).catch((e) => setError(String((e as Error)?.message ?? e))); }}>열기</Button>
      <Button onClick={() => setAskExternal(false)}>취소</Button>
    </div>}
    {isTauri
      ? (src && <iframe key={src} className="html-preview-frame" title={`${name} 미리보기`} src={src} sandbox={sandboxFor(scripts)} referrerPolicy="no-referrer" allow="" />)
      : <iframe className="html-preview-frame" title={`${name} 미리보기`} srcDoc={srcdocFor(html)} sandbox={sandboxFor(false)} referrerPolicy="no-referrer" allow="" />}
  </Dialog>;
}
