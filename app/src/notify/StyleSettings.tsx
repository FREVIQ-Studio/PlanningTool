// 알림 창 모양 고르기(설정 화면, 알림 소리 옆, 0.6.3)
import { useState } from 'react';
import { Eye } from 'lucide-react';
import { POPUP_STYLES } from './popupModel';
import { previewPopup, saveStyle, usePopupStyle } from './stylePrefs';
import './notify-settings.css';

export function StyleSettings({ uid, me }: { uid: string | null | undefined; me?: string | null }) {
  const style = usePopupStyle(uid);
  const [err, setErr] = useState<string | null>(null);
  const hint = POPUP_STYLES.find((s) => s.id === style)?.hint;
  return <div className="fn-style">
    <div className="fn-style-tabs" role="radiogroup" aria-label="알림 창 모양">
      {POPUP_STYLES.map((s) => <button key={s.id} type="button" role="radio" aria-checked={style === s.id}
        className={`fn-style-tab${style === s.id ? ' is-on' : ''}`} disabled={!uid}
        onClick={() => { if (uid) saveStyle(uid, s.id); }}>
        <span className={`fn-style-swatch fn-swatch-${s.id}`} aria-hidden />{s.label}
      </button>)}
    </div>
    {hint && <p className="fn-style-hint">{hint}</p>}
    <div className="row gap wrap">
      <button type="button" className="fn-style-preview" disabled={!uid}
        onClick={() => { setErr(null); void previewPopup(me).catch((e) => setErr(e instanceof Error ? e.message : String(e))); }}>
        <Eye size={14} aria-hidden /> 테스트 알림 보기
      </button>
    </div>
    {err && <p className="fn-style-hint">미리 보기를 띄우지 못했습니다: {err}</p>}
  </div>;
}
