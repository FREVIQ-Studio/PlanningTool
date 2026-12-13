// 메신저 첨부의 영상·소리 재생.
// - 저절로 받거나 틀지 않는다. 재생을 누르면 Rust 파일 캐시로 받아(25MB까지) Blob URL로 튼다.
// - 이 WebView가 풀 수 없는 형식, 받다가·틀다가 실패한 파일은 지금의 내려받기 칩으로 보인다.
// - 한 번에 하나만 소리가 난다.
import { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import type { FileMeta } from './protocol';
import { FileChip } from './MessageParts';
import { chat, errorText } from './transport';
import '../styles/chat/media.css';

type Kind = 'video' | 'audio';
// 서버가 형식을 모르는 확장자는 application/octet-stream으로 온다. 확장자로 정한 형식만 Blob에 붙인다.
// mov는 담긴 코덱이 H.264면 mp4로 풀린다
const BY_EXT: Record<string, { kind: Kind; type: string }> = {
  mp4: { kind: 'video', type: 'video/mp4' }, m4v: { kind: 'video', type: 'video/mp4' }, mov: { kind: 'video', type: 'video/mp4' }, webm: { kind: 'video', type: 'video/webm' },
  mp3: { kind: 'audio', type: 'audio/mpeg' }, wav: { kind: 'audio', type: 'audio/wav' }, ogg: { kind: 'audio', type: 'audio/ogg' }, oga: { kind: 'audio', type: 'audio/ogg' },
  opus: { kind: 'audio', type: 'audio/ogg' }, m4a: { kind: 'audio', type: 'audio/mp4' }, flac: { kind: 'audio', type: 'audio/flac' },
};

export function mediaOf(f: Pick<FileMeta, 'name' | 'content_type' | 'status'>): { kind: Kind; type: string } | null {
  if (f.status !== 'ready') return null;
  if (f.content_type !== 'application/octet-stream' && !/^(video|audio)\//.test(f.content_type)) return null;
  return BY_EXT[f.name.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}

const playable = new Map<string, boolean>();
export function canPlay(m: { kind: Kind; type: string }): boolean {
  const hit = playable.get(m.type);
  if (hit !== undefined) return hit;
  const ok = document.createElement(m.kind).canPlayType?.(m.type) !== '';
  playable.set(m.type, ok);
  return ok;
}

let playing: HTMLMediaElement | null = null;
const solo = (el: HTMLMediaElement) => {
  if (playing && playing !== el) playing.pause();
  playing = el;
};

export function MediaFile({ f }: { f: FileMeta }) {
  const media = mediaOf(f);
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'on'>('idle');
  const [error, setError] = useState<{ text: string; broken: boolean } | null>(null);
  const el = useRef<HTMLMediaElement | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; if (playing && playing === el.current) playing = null; }; }, []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  if (!media || !canPlay(media)) return <FileChip f={f} />;
  const start = async () => {
    setState('loading');
    setError(null);
    try {
      const bytes = await chat.image(f.id, f.sha256);
      if (!live.current) return;
      setUrl(URL.createObjectURL(new Blob([bytes as BlobPart], { type: media.type })));
      setState('on');
    } catch (e) {
      if (live.current) { setState('idle'); setError({ text: `받지 못했습니다: ${errorText(e)}`, broken: false }); }
    }
  };
  // 형식은 맞아도 코덱을 풀지 못할 수 있다(HEVC 등)
  const broke = () => { setState('idle'); setUrl(null); setError({ text: '이 앱에서 재생할 수 없는 파일입니다. 내려받아 여세요.', broken: true }); };
  const common = { ref: (x: HTMLMediaElement | null) => { el.current = x; }, src: url ?? undefined, controls: true, autoPlay: true, controlsList: 'nodownload', 'aria-label': f.name,
    onPlay: (e: { currentTarget: HTMLMediaElement }) => solo(e.currentTarget), onError: broke };
  return <div className="chat-media">
    {state === 'on' && url && (media.kind === 'video' ? <video {...common} className="chat-media-video" /> : <audio {...common} className="chat-media-audio" />)}
    <span className="chat-media-row">
      {state !== 'on' && !error?.broken && <button type="button" className="chat-media-play" disabled={state === 'loading'} onClick={() => void start()}
        aria-label={`${f.name} 재생`} title={media.kind === 'video' ? '영상 재생' : '소리 재생'}><Play size={15} fill="currentColor" /></button>}
      <FileChip f={f} />
      {state === 'loading' && <span className="muted small" role="status">받는 중…</span>}
    </span>
    {error && <span className="muted small" role="alert">{error.text}</span>}
  </div>;
}
