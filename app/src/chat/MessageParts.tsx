// 메시지에 붙는 것: 공유 코드 카드, 첨부(이미지·파일), 반응.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Download, FileText, SmilePlus } from 'lucide-react';
import { extractShareCodes, targetPath, type ShareTarget } from '../lib/shareCode';
import { EmojiPicker } from '../v055/EmojiPicker';
import { useToast } from '../components/ui';
import type { FileMeta, Message, User } from './protocol';
import { cachedShareInfo, lookupShare, type ShareInfo } from './shareLookup';
import { chat, errorText } from './transport';
import { MediaFile } from './MediaFile';

const KIND_LABEL: Record<ShareTarget['kind'], string> = { doc: '기획서', item: '항목', issue: '이슈', build: '빌드', chat: '메신저', msg: '메시지' };

function ShareCard({ code, target }: { code: string; target: ShareTarget }) {
  const nav = useNavigate();
  const [info, setInfo] = useState<ShareInfo | null | undefined>(() => cachedShareInfo(target));
  useEffect(() => {
    let live = true;
    if (info === undefined) void lookupShare(target).then((v) => { if (live) setInfo(v); });
    return () => { live = false; };
  }, [code]); // eslint-disable-line react-hooks/exhaustive-deps
  const version = 'version' in target && target.version ? `v${target.version}` : null;
  return <button type="button" className="chat-card" onClick={() => nav(targetPath(target))} title={`${code} 열기`}>
    <span className="chat-card-kind">{KIND_LABEL[target.kind]}</span>
    <span className="chat-card-title">{info?.title ?? code}</span>
    <span className="chat-card-meta">{[info ? code : null, version, info?.extra, info?.status].filter(Boolean).join(' · ')}</span>
  </button>;
}

/** 메시지에 든 모든 공유 코드를 카드로(최대 5개) */
export function ShareCards({ body }: { body: string }) {
  const codes = extractShareCodes(body).slice(0, 5);
  if (!codes.length) return null;
  return <div className="chat-cards">{codes.map((c) => <ShareCard key={c.code} code={c.code} target={c.target} />)}</div>;
}

const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`);
// SVG·HTML은 그림으로 띄우지 않는다(설계 6.5)
const INLINE_IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const isInlineImage = (f: FileMeta) => INLINE_IMAGE.has(f.content_type) && f.status === 'ready';

function ImageFile({ f, onOpen }: { f: FileMeta; onOpen: (url: string) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    chat.image(f.id, f.sha256).then((bytes) => {
      if (!live) return;
      made = URL.createObjectURL(new Blob([bytes as BlobPart], { type: f.content_type }));
      setUrl(made);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [f.id, f.sha256, f.content_type]);
  // 표시 영역은 서버가 헤더에서 읽은 너비·높이로 먼저 잡는다
  const w = Math.min(f.width ?? 360, 360);
  const h = f.width && f.height ? Math.round((w / f.width) * f.height) : 200;
  if (failed) return <FileChip f={f} />;
  return <button type="button" className="chat-image" style={{ width: w, height: Math.min(h, 360) }} onClick={() => url && onOpen(url)} aria-label={`${f.name} 크게 보기`}>
    {url ? <img src={url} alt={f.name} /> : <span className="chat-image-wait" />}
  </button>;
}

export function FileChip({ f }: { f: FileMeta }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const blocked = f.status !== 'ready';
  const save = async () => {
    setBusy(true);
    try {
      const path = await chat.download(f.id, f.name);
      toast(`다운로드 폴더에 저장했습니다: ${path.split(/[\\/]/).pop()}`);
    } catch (e) { toast(errorText(e), 'err'); } finally { setBusy(false); }
  };
  return <span className={`chat-file${blocked ? ' chat-file-blocked' : ''}`}>
    <FileText size={16} />
    <span className="chat-file-name" title={f.name}>{f.name}</span>
    <span className="chat-file-size">{blocked ? '차단됨' : fmtSize(f.size)}</span>
    {!blocked && <button type="button" className="v055-tool" aria-label={`${f.name} 내려받기`} disabled={busy} onClick={() => void save()}><Download size={15} /></button>}
  </span>;
}

export function Attachments({ files }: { files: FileMeta[] }) {
  const [big, setBig] = useState<string | null>(null);
  if (!files.length) return null;
  return <div className="chat-files">
    {files.map((f) => (isInlineImage(f) ? <ImageFile key={f.id} f={f} onOpen={setBig} /> : <MediaFile key={f.id} f={f} />))}
    {big && <div className="chat-lightbox" role="dialog" aria-label="이미지 크게 보기" onClick={() => setBig(null)}
      onKeyDown={(e) => { if (e.key === 'Escape') setBig(null); }} tabIndex={-1}><img src={big} alt="" /></div>}
  </div>;
}

export function Reactions({ m, me, users, onToggle }: { m: Message; me: string | undefined; users: Record<string, User>; onToggle: (emoji: string) => void }) {
  const [pick, setPick] = useState(false);
  const pickAnchor = useRef<HTMLButtonElement>(null);
  if (!m.reactions.length) return null;
  return <div className="chat-reactions">
    {m.reactions.map((r) => {
      const mine = !!me && r.user_ids.includes(me);
      const who = r.user_ids.map((u) => users[u]?.display_name ?? '알 수 없음').join(', ');
      return <button key={r.emoji} type="button" className={`chat-reaction${mine ? ' chat-reaction-mine' : ''}`} aria-pressed={mine}
        title={who} onClick={() => onToggle(r.emoji)}><span>{r.emoji}</span><span>{r.count}</span></button>;
    })}
    <span className="v055-emoji-wrap">
      <button ref={pickAnchor} type="button" className="chat-reaction chat-reaction-add" aria-label="반응 더하기" data-emoji-toggle onClick={() => setPick((v) => !v)}><SmilePlus size={14} /></button>
      {pick && <EmojiPicker anchor={pickAnchor} onPick={(e) => { setPick(false); onToggle(e); }} onClose={() => setPick(false)} />}
    </span>
  </div>;
}
