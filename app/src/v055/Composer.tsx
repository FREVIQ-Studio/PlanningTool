// v0.5.5 슬랙 방식 메시지 입력창: 둥근 박스 하나 안에 입력란, 아래 도구 줄(첨부·이모지·@멘션·서식 토글)과 오른쪽 끝 보내기.
// Enter 보내기, Shift+Enter 줄바꿈. "Aa"로 위쪽 서식 줄(굵게·기울임·취소선·코드·링크)을 켜고 끈다.
// @멘션 자동완성은 v3 MentionInput을 그대로 쓴다.
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { AtSign, Bold, Code, Italic, Link2, Plus, SendHorizontal, Smile, Strikethrough, Type } from 'lucide-react';
import { MentionInput, type Mentionable } from '../v3/Mention';
import { EmojiPicker } from './EmojiPicker';
import './slack.css';

const FORMAT_KEY = 'folio.composer.format';
const readFormatPref = () => { try { return localStorage.getItem(FORMAT_KEY) === '1'; } catch { return false; } };
const writeFormatPref = (on: boolean) => { try { localStorage.setItem(FORMAT_KEY, on ? '1' : '0'); } catch { /* 저장 못 해도 동작 */ } };

// 선택 영역을 표시로 감싼다. 선택이 없으면 표시 한 쌍을 넣고 커서를 가운데 둔다.
export function wrapSelection(text: string, start: number, end: number, before: string, after = before, placeholder = '') {
  const inner = text.slice(start, end) || placeholder;
  const next = text.slice(0, start) + before + inner + after + text.slice(end);
  return { next, selStart: start + before.length, selEnd: start + before.length + inner.length, insert: before + inner + after };
}

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  members: Mentionable[];
  picked: Record<string, string>;
  onPick: (picked: Record<string, string>) => void;
  label: string;
  placeholder: string;
  maxLength?: number;
  pending?: boolean;
  // 첨부(이미 지원하는 화면만): 파일을 고르면 넘긴다. 붙여넣기·끌어 놓기는 drop으로 받는다.
  onAttach?: (files: File[]) => void;
  attachAccept?: string;
  attachBusy?: boolean;
  // 첨부 단추를 누를 때 파일 입력 대신 부른다(메신저: 앱의 파일 고르기 창으로 고른다)
  onAttachClick?: () => void;
  // 본문 없이 첨부만으로 보낼 수 있다(메신저)
  canSendEmpty?: boolean;
  drop?: { over: boolean; bind: { onPaste: (e: ClipboardEvent) => void; onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void } };
  // 도구 줄 왼쪽 끝에 붙는 추가 버튼(예: 질문으로 올리기)
  extra?: ReactNode;
  // 위쪽 안내 줄(예: 답글 대상)
  header?: ReactNode;
  // 수정·답글처럼 취소할 수 있는 입력: Esc로 취소하고 "취소" 버튼이 보인다
  onCancel?: () => void;
  submitLabel?: string;
  autoFocus?: boolean;
  compact?: boolean;
  /** 0.6.2 메신저: 한글 조합 중 Enter도 확정 뒤 보낸다(MentionInput imeEnterSends) */
  imeEnterSends?: boolean;
}

export function Composer(props: ComposerProps) {
  const {
    value, onChange, onSubmit, members, picked, onPick, label, placeholder, maxLength = 4000, pending = false,
    onAttach, attachAccept, attachBusy = false, drop, extra, header, onCancel, submitLabel, autoFocus, compact, onAttachClick, canSendEmpty, imeEnterSends,
  } = props;
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const [format, setFormat] = useState(readFormatPref);
  const [emoji, setEmoji] = useState(false);
  const canSend = (!!value.trim() || !!canSendEmpty) && !pending && !attachBusy;
  const textarea = () => box.current?.querySelector('textarea') ?? null;

  useEffect(() => {
    if (!autoFocus) return;
    const el = textarea();
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);

  // 입력란에 글자를 넣는다. execCommand로 넣어 되돌리기(Ctrl+Z)와 @멘션 자동완성이 그대로 동작한다.
  const insert = useCallback((text: string, selStart?: number, selEnd?: number, replaceFrom?: number, replaceTo?: number) => {
    const el = textarea();
    if (!el) { onChange(value + text); return; }
    el.focus();
    const from = replaceFrom ?? el.selectionStart ?? el.value.length;
    const to = replaceTo ?? el.selectionEnd ?? from;
    el.setSelectionRange(from, to);
    let done = false;
    try { done = document.execCommand?.('insertText', false, text) ?? false; } catch { done = false; }
    if (!done) {
      const next = el.value.slice(0, from) + text + el.value.slice(to);
      onChange(next);
    }
    const a = selStart ?? from + text.length;
    const b = selEnd ?? a;
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a, b); });
  }, [onChange, value]);

  const wrap = (before: string, after = before, placeholderText = '') => {
    const el = textarea();
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    const w = wrapSelection(el?.value ?? value, start, end, before, after, placeholderText);
    insert(w.insert, w.selStart, w.selEnd, start, end);
  };
  const link = () => {
    const el = textarea();
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    const text = (el?.value ?? value).slice(start, end) || '링크';
    const piece = `[${text}](https://)`;
    // 주소 자리("https://" 뒤)에 커서를 둔다
    const at = start + text.length + 3 + 'https://'.length;
    insert(piece, at, at, start, end);
  };
  const mention = () => {
    const el = textarea();
    const at = el?.selectionStart ?? value.length;
    const prev = (el?.value ?? value)[at - 1];
    insert(prev && !/\s/.test(prev) ? ' @' : '@');
  };
  const toggleFormat = () => setFormat((on) => { writeFormatPref(!on); return !on; });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape' && onCancel && !e.defaultPrevented) { e.preventDefault(); onCancel(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'b' && !e.shiftKey) { e.preventDefault(); wrap('**'); }
      else if (k === 'i' && !e.shiftKey) { e.preventDefault(); wrap('_'); }
      else if (k === 'x' && e.shiftKey) { e.preventDefault(); wrap('~~'); }
    }
  };

  const fmt = (labelText: string, icon: ReactNode, act: () => void) =>
    <button type="button" className="v055-tool" aria-label={labelText} title={labelText} onMouseDown={(e) => e.preventDefault()} onClick={act}>{icon}</button>;

  return <div
    ref={box}
    className={`v055-composer${focused ? ' v055-focus' : ''}${drop?.over ? ' v055-drop-over' : ''}${compact ? ' v055-compact' : ''}`}
    onFocus={() => setFocused(true)}
    onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false); }}
    onKeyDown={onKeyDown}
    {...drop?.bind}
  >
    {header && <div className="v055-composer-head">{header}</div>}
    {format && <div className="v055-formatbar" role="toolbar" aria-label="서식">
      {fmt('굵게 (Ctrl+B)', <Bold size={15} />, () => wrap('**'))}
      {fmt('기울임 (Ctrl+I)', <Italic size={15} />, () => wrap('_'))}
      {fmt('취소선 (Ctrl+Shift+X)', <Strikethrough size={15} />, () => wrap('~~'))}
      <span className="v055-sep" aria-hidden="true" />
      {fmt('링크', <Link2 size={15} />, link)}
      {fmt('코드', <Code size={15} />, () => wrap('`'))}
    </div>}
    <MentionInput label={label} rows={1} maxLength={maxLength} value={value} onChange={onChange} members={members}
      picked={picked} onPick={onPick} onSubmit={() => { if (canSend) onSubmit(); }} enterSends imeEnterSends={imeEnterSends} placeholder={placeholder} />
    <div className="v055-toolbar">
      <div className="v055-tools">
        {(onAttach || onAttachClick) && <>
          <button type="button" className="v055-tool v055-tool-round" aria-label="파일 첨부" title="파일 첨부 (붙여넣기·끌어 놓기도 됩니다)"
            disabled={attachBusy} onClick={() => (onAttachClick ? onAttachClick() : file.current?.click())}><Plus size={16} /></button>
          <input ref={file} type="file" hidden multiple accept={attachAccept}
            onChange={(e) => { const list = Array.from(e.target.files ?? []); e.target.value = ''; if (list.length) onAttach?.(list); }} />
        </>}
        <span className="v055-emoji-wrap">
          <button type="button" className="v055-tool" aria-label="이모지" title="이모지" aria-expanded={emoji} data-emoji-toggle
            onMouseDown={(e) => e.preventDefault()} onClick={() => setEmoji((v) => !v)}><Smile size={16} /></button>
          {emoji && <EmojiPicker onPick={(em) => { setEmoji(false); insert(em); }} onClose={() => setEmoji(false)} />}
        </span>
        {fmt('멘션 (@)', <AtSign size={16} />, mention)}
        <button type="button" className="v055-tool" aria-label="서식 도구" title={format ? '서식 도구 숨기기' : '서식 도구 보이기'}
          aria-pressed={format} onMouseDown={(e) => e.preventDefault()} onClick={toggleFormat}><Type size={16} /></button>
        {extra}
        {attachBusy && <span className="v055-hint">올리는 중…</span>}
      </div>
      <div className="v055-send-area">
        {onCancel && <button type="button" className="v055-text-btn" onClick={onCancel}>취소</button>}
        {submitLabel
          ? <button type="button" className="v055-text-btn v055-save" disabled={!canSend} onClick={onSubmit}>{submitLabel}</button>
          : <button type="button" className="v055-send" aria-label="보내기" title="보내기 (Enter) · 줄바꿈 Shift+Enter"
            disabled={!canSend} onClick={onSubmit}><SendHorizontal size={16} /></button>}
      </div>
    </div>
  </div>;
}
