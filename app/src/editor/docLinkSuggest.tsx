// [[ 기획서 링크 고르기: 블록 편집기용 제안 확장과, 블록·마크다운 편집이 함께 쓰는 목록.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Extension } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { docLinkMarkdown, docLinkQuery, docLinkText, filterLinkDocs, type LinkDoc } from '../lib/docLink';
import './docLink.css';

export interface DocLinkState { items: LinkDoc[]; index: number; rect: { left: number; bottom: number; top: number } | null; pick: (d: LinkDoc) => void }

export function DocLinkMenu({ state, onHover }: { state: DocLinkState; onHover: (index: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('.active')?.scrollIntoView?.({ block: 'nearest' }); }, [state.index]);
  if (!state.rect) return null;
  const below = state.rect.bottom + 6 + 300 < window.innerHeight;
  return createPortal(
    <div ref={list} className="doc-link-menu" role="listbox" aria-label="기획서 링크 넣기"
      style={{ left: Math.max(8, Math.min(state.rect.left, window.innerWidth - 348)), ...(below ? { top: state.rect.bottom + 6 } : { bottom: window.innerHeight - state.rect.top + 6 }) }}>
      {state.items.length === 0 && <div className="doc-link-empty">맞는 기획서가 없습니다</div>}
      {state.items.map((d, i) => <button key={d.id} type="button" role="option" aria-selected={i === state.index} className={i === state.index ? 'active' : ''}
        onMouseEnter={() => onHover(i)} onMouseDown={(e) => { e.preventDefault(); state.pick(d); }}>
        <b>{d.title}</b><small>DOC-{d.id}{d.path ? ` · ${d.path}` : ''}</small>
      </button>)}
    </div>, document.body);
}

// 목록에서 쓰는 키면 다음 상태를 정한다. 'pick'·'close'는 부르는 쪽이 처리한다.
function menuKey(key: string, s: DocLinkState): DocLinkState | 'pick' | 'close' | null {
  if (key === 'Escape') return 'close';
  if (!s.items.length) return null;
  if (key === 'ArrowDown') return { ...s, index: (s.index + 1) % s.items.length };
  if (key === 'ArrowUp') return { ...s, index: (s.index - 1 + s.items.length) % s.items.length };
  return key === 'Enter' || key === 'Tab' ? 'pick' : null;
}

export function docLinkExtension(getDocs: () => LinkDoc[], state: RefObject<DocLinkState | null>, set: (s: DocLinkState | null) => void) {
  return Extension.create({
    name: 'ptDocLink',
    addProseMirrorPlugins() {
      return [Suggestion<LinkDoc, LinkDoc>({
        editor: this.editor,
        char: '[[',
        pluginKey: new PluginKey('ptDocLink'),
        allowSpaces: true,
        allowedPrefixes: null,
        allow: ({ state: st, range }) => { const parent = st.doc.resolve(range.from).parent.type; return !parent.spec.code && parent.name !== 'detailsSummary'; },
        items: ({ query }) => (docLinkQuery(`[[${query}`, query.length + 2) ? filterLinkDocs(getDocs(), query) : []),
        command: ({ editor, range, props }) => {
          editor.chain().focus().insertContentAt(range, [
            { type: 'text', text: docLinkText(props), marks: [{ type: 'link', attrs: { href: `DOC-${props.id}` } }] },
          ]).unsetMark('link').run();
        },
        render: () => {
          const sync = (p: SuggestionProps<LinkDoc, LinkDoc>) => {
            // 맞는 문서 없이 글을 이어 쓰면 목록을 치운다
            if (!p.items.length && /\s|\]/.test(p.query)) { set(null); return; }
            const prev = state.current;
            const same = prev && prev.items.length === p.items.length && prev.items.every((d, i) => d.id === p.items[i].id);
            set({ items: p.items, index: same ? prev.index : 0, rect: p.clientRect?.() ?? null, pick: p.command });
          };
          return {
            onStart: sync, onUpdate: sync, onExit: () => set(null),
            onKeyDown: ({ event }: SuggestionKeyDownProps) => {
              const s = state.current;
              if (!s || event.isComposing || event.keyCode === 229) return false;
              const r = menuKey(event.key, s);
              if (r === null) return false;
              if (r === 'close') set(null);
              else if (r === 'pick') s.pick(s.items[s.index]);
              else set(r);
              return true;
            },
          };
        },
      })];
    },
  });
}

// 입력칸 안 커서의 화면 위치: 같은 글꼴·폭의 숨은 상자에 커서 앞 글자를 넣어 잰다
function caretRect(el: HTMLTextAreaElement, at: number) {
  const cs = getComputedStyle(el);
  const box = document.createElement('div');
  for (const k of ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'line-height', 'padding', 'border-width', 'border-style', 'box-sizing', 'tab-size', 'word-break', 'overflow-wrap']) box.style.setProperty(k, cs.getPropertyValue(k));
  Object.assign(box.style, { position: 'fixed', visibility: 'hidden', left: '0', top: '0', whiteSpace: 'pre-wrap', width: `${el.clientWidth}px` });
  box.textContent = el.value.slice(0, at);
  const mark = document.createElement('span');
  mark.textContent = '​';
  box.append(mark);
  document.body.append(box);
  const m = mark.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  box.remove();
  const top = Math.min(Math.max(r.top + m.top - el.scrollTop, r.top), r.bottom - 20);
  return { left: r.left + m.left, top, bottom: top + m.height };
}

/** 마크다운 입력칸(textarea)용. 바뀐 본문은 onChange로 돌려준다. */
export function useTextareaDocLink(ref: RefObject<HTMLTextAreaElement | null>, docs: LinkDoc[], onChange: (v: string) => void) {
  const [menu, setMenu] = useState<DocLinkState | null>(null);
  const closedAt = useRef<number | null>(null);
  const sync = () => {
    const el = ref.current;
    const q = el && el.selectionStart === el.selectionEnd ? docLinkQuery(el.value, el.selectionStart) : null;
    if (!el || !q) { closedAt.current = null; setMenu(null); return; }
    const items = filterLinkDocs(docs, q.query);
    if (closedAt.current === q.start || (!items.length && /\s/.test(q.query))) { setMenu(null); return; }
    const end = el.selectionStart;
    setMenu((prev) => ({
      items, rect: caretRect(el, q.start),
      index: prev && prev.items.length === items.length && prev.items.every((d, i) => d.id === items[i].id) ? prev.index : 0,
      pick: (d) => {
        const md = docLinkMarkdown(d);
        onChange(el.value.slice(0, q.start) + md + el.value.slice(end));
        setMenu(null);
        requestAnimationFrame(() => { el.focus(); el.setSelectionRange(q.start + md.length, q.start + md.length); });
      },
    }));
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!menu || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const r = menuKey(e.key, menu);
    if (r === null) return;
    e.preventDefault();
    if (r === 'close') { closedAt.current = ref.current ? docLinkQuery(ref.current.value, ref.current.selectionStart)?.start ?? null : null; setMenu(null); }
    else if (r === 'pick') menu.pick(menu.items[menu.index]);
    else setMenu(r);
  };
  return {
    sync, onKeyDown, close: () => setMenu(null),
    node: menu && <DocLinkMenu state={menu} onHover={(index) => setMenu({ ...menu, index })} />,
  };
}
