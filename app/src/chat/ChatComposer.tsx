// 메신저 입력창 (설계 9.1). 0.5.5 슬랙식 입력창(Composer)을 그대로 쓰고 첨부·멘션·입력 중 신호를 붙인다.
// - 첨부 단추: 앱의 파일 고르기 창 → Rust가 디스크에서 바로 올린다(파일 바이트가 WebView를 지나지 않는다).
// - 붙여넣기·끌어 놓기: 이미지는 긴 변 2560px WebP로 줄여(GIF 제외) 이진 IPC로 넘긴다. 25MB까지.
// - "@채널"·"@여기"는 저장 형식 @[채널](channel)·@[여기](here)로 바꾼다.
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { X } from 'lucide-react';
import { Composer } from '../v055/Composer';
import { encodeMentions, type Mentionable } from '../v3/Mention';
import { useToast } from '../components/ui';
import type { FileMeta } from './protocol';
import type { ChatController } from './controller';
import { encodeBroadcast } from './MessageRow';
import { chat, errorText, newRequestId } from './transport';

export const FILE_MAX = 25 * 1024 * 1024;
const IMAGE_SIDE = 2560;
const TYPING_EVERY_MS = 4000;

interface Upload { key: string; name: string; size: number; state: 'uploading' | 'ready' | 'failed'; file?: FileMeta; error?: string; retry?: () => void }

// 대화별 입력 중 글자(다른 채널에 갔다 와도 남는다. 앱을 끄면 사라진다)
const drafts = new Map<string, { text: string; picked: Record<string, string> }>();

/** 긴 변 2560px WebP로 줄인다. 이미 작거나 GIF면 그대로 */
export async function shrinkImage(file: Blob & { name?: string }): Promise<{ blob: Blob; name: string; type: string }> {
  const name = file.name || 'image.png';
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || typeof createImageBitmap !== 'function') return { blob: file, name, type: file.type };
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, IMAGE_SIDE / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.type === 'image/webp') return { blob: file, name, type: file.type };
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.86));
  if (!blob) return { blob: file, name, type: file.type };
  return { blob, name: name.replace(/\.[^.]+$/, '') + '.webp', type: 'image/webp' };
}

export const BROADCAST: Mentionable[] = [{ id: 'channel', display_name: '채널' }, { id: 'here', display_name: '여기' }];

export function ChatComposer({ ctl, channelId, threadRootId, members, placeholder, disabled, label, postTitle, onSent }: {
  ctl: ChatController;
  channelId: number;
  threadRootId: number | null;
  members: Mentionable[];
  placeholder: string;
  label: string;
  disabled?: string | null;
  /** 포스트형 채널의 새 글: 제목이 있어야 보낸다 */
  postTitle?: string;
  onSent?: () => void;
}) {
  const toast = useToast();
  const draftKey = `${channelId}:${threadRootId ?? ''}`;
  const [text, setText] = useState(() => drafts.get(draftKey)?.text ?? '');
  const [picked, setPicked] = useState<Record<string, string>>(() => drafts.get(draftKey)?.picked ?? {});
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [over, setOver] = useState(false);
  const lastTyping = useRef(0);
  const mentionables = useMemo(() => [...BROADCAST, ...members], [members]);

  useEffect(() => { drafts.set(draftKey, { text, picked }); }, [draftKey, text, picked]);

  const change = (v: string) => {
    setText(v);
    const now = Date.now();
    if (v && now - lastTyping.current > TYPING_EVERY_MS) {
      lastTyping.current = now;
      ctl.typing(channelId, threadRootId);
    }
  };

  const track = (name: string, size: number, run: (requestId: string) => Promise<{ file: FileMeta }>) => {
    const key = newRequestId();
    // 같은 요청 ID로 다시 올리면 서버가 같은 파일을 돌려준다(설계 7.6)
    const go = () => {
      setUploads((l) => l.map((u) => (u.key === key ? { ...u, state: 'uploading', error: undefined } : u)));
      run(key).then((r) => setUploads((l) => l.map((u) => (u.key === key ? { ...u, state: 'ready', file: r.file } : u))))
        .catch((e) => setUploads((l) => l.map((u) => (u.key === key ? { ...u, state: 'failed', error: errorText(e) } : u))));
    };
    setUploads((l) => [...l, { key, name, size, state: 'uploading', retry: go }]);
    go();
  };

  const pickFiles = async () => {
    try {
      for (const f of await chat.pickFiles()) {
        if (f.size > FILE_MAX) { toast(`${f.name}: 25MB를 넘는 파일은 올릴 수 없습니다. 큰 원본은 NAS·드라이브 링크를 붙이세요.`, 'err'); continue; }
        track(f.name, f.size, (rid) => chat.uploadPicked(f.token, rid));
      }
    } catch (e) { toast(errorText(e), 'err'); }
  };

  const addBlobs = (files: File[]) => {
    for (const f of files) {
      void shrinkImage(f).then(async ({ blob, name, type }) => {
        if (blob.size > FILE_MAX) { toast(`${name}: 25MB를 넘는 파일은 올릴 수 없습니다.`, 'err'); return; }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        track(name, blob.size, (rid) => chat.uploadBytes(name, type, bytes, rid));
      }).catch((e) => toast(errorText(e), 'err'));
    }
  };

  const drop = {
    over,
    bind: {
      onPaste: (e: ClipboardEvent) => {
        const files = Array.from(e.clipboardData?.files ?? []);
        if (files.length) { e.preventDefault(); addBlobs(files); }
      },
      onDragOver: (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); setOver(true); } },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length) { e.preventDefault(); addBlobs(files); }
      },
    },
  };

  const busy = uploads.some((u) => u.state === 'uploading');
  const ready = uploads.filter((u) => u.state === 'ready' && u.file).map((u) => u.file!);
  const submit = () => {
    const body = encodeBroadcast(encodeMentions(text.trim(), mentionables, picked));
    if (!body && !ready.length) return;
    if (body.length > 8000) { toast('메시지는 8,000자까지입니다. 더 긴 글은 파일로 올리세요.', 'err'); return; }
    const title = postTitle?.normalize('NFC').trim() ?? '';
    if (postTitle !== undefined && !title) { toast('글 제목을 넣으세요.', 'err'); return; }
    void ctl.send(channelId, body, threadRootId, ready, postTitle !== undefined ? title : null);
    onSent?.();
    setText('');
    setPicked({});
    setUploads((l) => l.filter((u) => u.state !== 'ready'));
    drafts.delete(draftKey);
  };

  if (disabled) return <div className="chat-composer-off" role="status">{disabled}</div>;

  return <div className="chat-composer">
    {uploads.length > 0 && <ul className="chat-uploads" aria-label="올릴 파일">
      {uploads.map((u) => <li key={u.key} className={`chat-upload chat-upload-${u.state}`}>
        <span className="chat-upload-name" title={u.name}>{u.name}</span>
        <span className="chat-upload-state">{u.state === 'uploading' ? '올리는 중…' : u.state === 'failed' ? (u.error ?? '실패') : '준비됨'}</span>
        {u.state === 'failed' && <button type="button" className="v055-text-btn" onClick={u.retry}>다시</button>}
        <button type="button" className="v055-tool" aria-label={`${u.name} 빼기`} onClick={() => setUploads((l) => l.filter((x) => x.key !== u.key))}><X size={14} /></button>
      </li>)}
    </ul>}
    <Composer value={text} onChange={change} onSubmit={submit} members={mentionables} picked={picked} onPick={setPicked}
      label={label} placeholder={placeholder} maxLength={8000} onAttachClick={() => void pickFiles()} attachBusy={busy}
      canSendEmpty={ready.length > 0} drop={drop} imeEnterSends />
  </div>;
}
