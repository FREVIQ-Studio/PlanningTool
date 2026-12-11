// 알림 소리 고르기(설정 화면과 메신저 알림 메뉴에서 같이 쓴다, 0.6.3)
import { Play, Volume2, VolumeX } from 'lucide-react';
import { SOUND_OPTIONS, previewSound, saveSound, useSoundPrefs, type SoundId, type SoundPrefs } from './soundPrefs';
import './notify-settings.css';

const ROWS: { key: 'important' | 'regular'; label: string }[] = [
  { key: 'important', label: '멘션·DM' },
  { key: 'regular', label: '그 밖의 메시지·Folio 알림' },
];

export function SoundSettings({ uid, compact = false }: { uid: string | null | undefined; compact?: boolean }) {
  const p = useSoundPrefs(uid);
  const set = (next: SoundPrefs) => { if (uid) saveSound(uid, next); };
  return <div className={`fn-sound${compact ? ' fn-sound-compact' : ''}`}>
    {ROWS.map(({ key, label }) => <div key={key} className="fn-sound-row">
      <label className="fn-sound-label" htmlFor={`fn-sound-${key}`}>{label}</label>
      <select id={`fn-sound-${key}`} value={p[key]} disabled={!uid}
        onChange={(e) => {
          const id = e.target.value as SoundId;
          set({ ...p, [key]: id });
          void previewSound(id, p.volume).catch(() => {});
        }}>
        {SOUND_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      <button type="button" className="fn-sound-play" aria-label={`${label} 소리 미리 듣기`} title="미리 듣기"
        disabled={p[key] === 'none' || p.volume === 0} onClick={() => void previewSound(p[key], p.volume).catch(() => {})}>
        <Play size={14} />
      </button>
    </div>)}
    <div className="fn-sound-row">
      <label className="fn-sound-label" htmlFor="fn-sound-volume">크기</label>
      <span className="fn-sound-vol">
        {p.volume === 0 ? <VolumeX size={14} aria-hidden /> : <Volume2 size={14} aria-hidden />}
        <input id="fn-sound-volume" type="range" min={0} max={100} step={5} value={p.volume} disabled={!uid}
          onChange={(e) => set({ ...p, volume: Number(e.target.value) })}
          onPointerUp={() => void previewSound(p.important !== 'none' ? p.important : p.regular, p.volume).catch(() => {})}
          onKeyUp={() => void previewSound(p.important !== 'none' ? p.important : p.regular, p.volume).catch(() => {})} />
        <output htmlFor="fn-sound-volume">{p.volume}%</output>
      </span>
    </div>
  </div>;
}
