// Folio 알림 창(notify.html, 0.6.3). Rust(popup.rs)가 보낸 카드를 오른쪽 아래에 쌓아 보인다.
// - 몇 초 뒤 사라지고, 마우스를 올리고 있으면 남는다. 누르면 본 창이 앞으로 와서 그 화면으로 간다. X로 닫는다.
// - 최대 5장. 최신이 맨 아래, 위로 갈수록 작고 흐리다. 새 카드가 오거나 닫히면 나머지는 미끄러지듯 자리를 옮긴다
//   (FLIP: transform·opacity만 움직인다). 쌓인 카드는 창 아래에 붙어 있고, 창이 줄어드는 것은 자리를 다 옮긴 뒤다.
// - 모양 세 가지(글래스·소프트 모던·미니멀 슬릭)는 popup://style로 바뀐다. 색은 앱 테마(토큰)를 따르거나, 이 창만 화이트·다크로 둔다.
// - 소프트 모던은 빠른 답장·읽음 처리를 한다(popup_reply·popup_mark_read, 카드 ID만 보낸다).
// - 창 크기와 자리는 Rust가 정한다. 여기서는 내용 높이만 알린다(popup_layout, 0이면 숨김).
// - 글자는 모두 textContent로 넣는다(서버가 준 미리보기를 HTML로 해석하지 않는다).
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import '../styles/tokens.css';
import { setWindowScheme, startTheme } from '../theme/store';
import './popup.css';
import {
  avatarColors, avatarHue, canAct, cardLabel, cardPill, depthOf, isPopupStyle, isPopupTone, relTime, splitMentions, DEFAULT_STYLE, DEFAULT_TONE, MAX_CARDS, SHOW_MS,
  type PopupCard,
} from './popupModel';

interface Live {
  card: PopupCard;
  slot: HTMLElement;
  time: HTMLElement;
  timer: number | null;
  left: number;
  since: number;
  /** 답장 입력 중이면 저절로 닫지 않는다 */
  held: boolean;
}

const stack = document.getElementById('stack')!;
const live = new Map<number, Live>();
let hovering = false;
const EXIT_MS = 240;
/** 남은 카드가 자리를 옮기는 시간(popup.css .fn-slot transition과 같다) */
const SETTLE_MS = 380;

// 앱과 같은 테마(색 토큰)를 쓴다. 본 창에서 테마를 바꾸면 storage 이벤트로 바로 따라온다
startTheme();

let layoutQueued = false;
function layout() {
  if (layoutQueued) return;
  layoutQueued = true;
  requestAnimationFrame(() => {
    layoutQueued = false;
    const h = live.size ? Math.ceil(stack.offsetHeight) : 0;
    void invoke('popup_layout', { height: h }).catch(() => {});
  });
}

/** 내 이름(멘션 칩). 서버 미리보기에는 멘션의 @가 없다 */
let me: string | null = null;
function applyStyle(look: unknown) {
  const o = look && typeof look === 'object' ? look as { style?: unknown; tone?: unknown; me?: unknown } : { style: look };
  document.documentElement.dataset.style = isPopupStyle(o.style) ? o.style : DEFAULT_STYLE;
  const tone = isPopupTone(o.tone) ? o.tone : DEFAULT_TONE;
  document.documentElement.dataset.tone = tone;
  setWindowScheme(tone === 'app' ? null : tone);
  if ('me' in o) me = typeof o.me === 'string' && o.me ? o.me : null;
  layout();
}
applyStyle(DEFAULT_STYLE);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// 고정 아이콘(서버 글자가 들어가지 않는다)
const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS: Record<string, { fill?: boolean; paths: string[] }> = {
  dm: { fill: true, paths: ['M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z'] },
  reply: { paths: ['M9 17 4 12 9 7', 'M20 18v-2a4 4 0 0 0-4-4H4'] },
  folio: { paths: ['M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'] },
  close: { paths: ['M18 6 6 18', 'M6 6l12 12'] },
  check: { paths: ['M20 6 9 17 4 12'] },
};
function icon(name: string, cls: string): SVGSVGElement {
  const def = ICONS[name];
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', def.fill ? 'currentColor' : 'none');
  if (!def.fill) {
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.4');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
  }
  for (const d of def.paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

function badge(kind: string): HTMLElement {
  const b = el('span', 'fn-badge');
  b.title = cardLabel(kind);
  if (kind === 'mention') b.textContent = '@';
  else if (kind === 'message') b.textContent = '#';
  else if (kind === 'info') b.textContent = 'i';
  else b.append(icon(kind === 'dm' || kind === 'reply' ? kind : 'folio', 'fn-badge-icon'));
  return b;
}

function startTimer(l: Live) {
  if (l.timer !== null || hovering || l.held) return;
  l.since = Date.now();
  l.timer = window.setTimeout(() => remove(l.card.id, true), l.left);
}

function pauseTimer(l: Live) {
  if (l.timer === null) return;
  clearTimeout(l.timer);
  l.timer = null;
  // 진행 막대(CSS 애니메이션)와 같이 멈추고 이어 간다
  l.left = Math.max(400, l.left - (Date.now() - l.since));
}

function restack() {
  const slots = [...live.values()].map((l) => l.slot);
  slots.forEach((s, i) => {
    const d = depthOf(slots.length - 1 - i);
    s.style.setProperty('--fn-depth', String(d.scale));
    s.style.setProperty('--fn-fade', String(d.opacity));
  });
}

/** 창 아래에서 잰 각 카드 자리(transform은 셈에 넣지 않는다) */
function bottoms(): Map<HTMLElement, number> {
  const m = new Map<HTMLElement, number>();
  const total = stack.offsetHeight;
  for (const s of stack.children as HTMLCollectionOf<HTMLElement>) m.set(s, total - (s.offsetTop + s.offsetHeight));
  return m;
}

/** 카드를 넣거나 빼고, 자리가 바뀐 카드는 예전 자리에서 새 자리로 미끄러지게 한다 */
function flip(mutate: () => void) {
  const before = bottoms();
  mutate();
  const after = bottoms();
  const moved: HTMLElement[] = [];
  for (const [s, b] of after) {
    const old = before.get(s);
    if (old === undefined || old === b) continue;
    s.style.transition = 'none';
    s.style.setProperty('--fn-dy', `${b - old}px`);
    moved.push(s);
  }
  if (!moved.length) return;
  void stack.offsetHeight; // 예전 자리를 먼저 그리게 한다
  for (const s of moved) {
    s.style.transition = '';
    s.style.setProperty('--fn-dy', '0px');
  }
}

function releaseFocusIfIdle() {
  if (![...live.values()].some((l) => l.held)) void invoke('popup_focus', { on: false }).catch(() => {});
}

function remove(id: number, tellRust: boolean) {
  const l = live.get(id);
  if (!l) return;
  if (l.timer !== null) clearTimeout(l.timer);
  live.delete(id);
  if (tellRust) void invoke('popup_dismiss', { id }).catch(() => {});
  // 마지막 카드가 닫히면 창이 숨는다. 커서가 그 자리에 있어도 mouseleave가 오지 않으니 여기서 푼다
  if (!live.size) { hovering = false; stack.classList.remove('fn-hover'); }
  if (l.held) { l.held = false; releaseFocusIfIdle(); }
  l.slot.classList.add('fn-out');
  restack();
  window.setTimeout(() => {
    flip(() => l.slot.remove());
    // 위 카드가 내려와 자리를 잡은 뒤에 창을 줄인다(먼저 줄이면 내려오는 카드가 잘린다)
    if (live.size) window.setTimeout(layout, SETTLE_MS); else layout();
  }, EXIT_MS);
}

function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e && typeof (e as { message: unknown }).message === 'string') return (e as { message: string }).message;
  return typeof e === 'string' ? e : '보내지 못했습니다.';
}

/** 소프트 모던: 답장하기 · 읽음 처리, 누르면 한 줄 입력 */
function actions(l: Live): HTMLElement {
  const { card } = l;
  const wrap = el('div', 'fn-actions');
  const row = el('div', 'fn-act-row');
  const replyBtn = el('button', 'fn-act fn-act-reply');
  replyBtn.type = 'button';
  replyBtn.append(icon('reply', 'fn-act-icon'), document.createTextNode('답장하기'));
  const readBtn = el('button', 'fn-act fn-act-read', '읽음 처리');
  readBtn.type = 'button';
  row.append(replyBtn, readBtn);

  const form = el('form', 'fn-reply');
  form.hidden = true;
  const input = el('input', 'fn-reply-input');
  input.type = 'text';
  input.maxLength = 4000;
  input.placeholder = card.chat?.thread_root_id ? '스레드에 답장 입력 후 Enter' : '빠른 답장 입력 후 Enter';
  input.setAttribute('aria-label', '빠른 답장');
  const send = el('button', 'fn-reply-send', '전송');
  send.type = 'submit';
  form.append(input, send);

  const note = el('div', 'fn-note');
  note.hidden = true;
  const say = (text: string, ok: boolean) => {
    note.replaceChildren();
    if (ok) note.append(icon('check', 'fn-act-icon'));
    note.append(document.createTextNode(text));
    note.classList.toggle('fn-note-err', !ok);
    note.hidden = false;
    layout();
  };

  const closeForm = () => {
    form.hidden = true;
    row.hidden = false;
    l.held = false;
    releaseFocusIfIdle();
    startTimer(l);
    layout();
  };

  replyBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    l.held = true;
    pauseTimer(l);
    l.slot.classList.add('fn-held');
    row.hidden = true;
    form.hidden = false;
    note.hidden = true;
    layout();
    // 입력하는 동안만 알림 창이 초점을 받는다
    void invoke('popup_focus', { on: true }).catch(() => {}).finally(() => input.focus());
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); l.slot.classList.remove('fn-held'); closeForm(); }
  });
  form.addEventListener('click', (e) => e.stopPropagation());
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    if (card.test) {
      form.hidden = true;
      say('미리 보기라 실제로 보내지 않았습니다', true);
      window.setTimeout(() => remove(card.id, true), 1400);
      return;
    }
    input.disabled = true;
    send.disabled = true;
    void invoke('popup_reply', { id: card.id, text }).then(() => {
      form.hidden = true;
      say('답장을 보냈습니다', true);
      window.setTimeout(() => remove(card.id, false), 1400);
    }, (err) => {
      input.disabled = false;
      send.disabled = false;
      say(errorText(err), false);
      input.focus();
    });
  });
  readBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (card.test) { remove(card.id, true); return; }
    readBtn.disabled = true;
    void invoke('popup_mark_read', { id: card.id }).then(() => remove(card.id, false), (err) => {
      readBtn.disabled = false;
      say(errorText(err), false);
    });
  });
  wrap.append(row, form, note);
  return wrap;
}

function add(card: PopupCard) {
  if (live.has(card.id)) return;
  const slot = el('article', `fn-slot fn-kind-${card.kind}`);
  slot.setAttribute('role', 'button');
  slot.setAttribute('aria-label', `${cardLabel(card.kind)}: ${card.title}`);
  slot.title = card.path ? '눌러서 열기' : 'Folio 열기';
  const box = el('div', 'fn-card');
  box.append(el('div', 'fn-glow'));
  const inner = el('div', 'fn-inner');
  const row = el('div', 'fn-row');

  const face = el('div', 'fn-face');
  const avatar = el('div', 'fn-avatar', card.author ? Array.from(card.author)[0] : 'F');
  if (card.author) {
    const hue = avatarHue(card.author);
    const [a, b] = avatarColors(hue);
    avatar.classList.add('fn-avatar-who');
    avatar.style.setProperty('--fn-hue', String(hue));
    avatar.style.setProperty('--fn-av-a', a);
    avatar.style.setProperty('--fn-av-b', b);
  } else avatar.classList.add('fn-avatar-app');
  face.append(avatar, badge(card.kind));

  const main = el('div', 'fn-main');
  const head = el('div', 'fn-head');
  const who = el('div', 'fn-who');
  who.append(el('span', 'fn-name', card.title), el('span', 'fn-pill', cardPill(card)));
  const meta = el('div', 'fn-meta');
  const time = el('time', 'fn-time', relTime(card.at_ms, Date.now()));
  const close = el('button', 'fn-close');
  close.type = 'button';
  close.setAttribute('aria-label', '알림 닫기');
  close.title = '닫기';
  close.append(icon('close', 'fn-close-icon'));
  close.addEventListener('click', (e) => { e.stopPropagation(); remove(card.id, true); });
  meta.append(time, close);
  head.append(who, meta);
  main.append(head);
  if (card.body) {
    const body = el('p', 'fn-body');
    for (const part of splitMentions(card.body, card.kind === 'mention' ? me : null)) body.append(part.mention ? el('span', 'fn-chip', part.text) : document.createTextNode(part.text));
    main.append(body);
  }
  row.append(face, main);
  inner.append(row);
  box.append(inner);

  const l: Live = { card, slot, time, timer: null, left: SHOW_MS, since: Date.now(), held: false };
  if (canAct(card)) inner.append(actions(l));
  const bar = el('div', 'fn-progress');
  bar.append(el('div', 'fn-progress-bar'));
  box.append(bar);
  slot.append(box);
  slot.style.setProperty('--fn-show', `${SHOW_MS}ms`);

  slot.addEventListener('click', () => {
    if (l.held) return;
    void invoke('popup_open', { id: card.id }).catch(() => {});
    remove(card.id, false);
  });
  // 아래에 붙이면 위 카드들이 한 칸씩 올라간다(창은 아래 끝이 그대로이고 위로 커진다)
  flip(() => stack.append(slot));
  live.set(card.id, l);
  // 넘치면 오래된 것부터 닫는다(답장 입력 중인 카드는 남긴다)
  while (live.size > MAX_CARDS) {
    const oldest = [...live.values()].find((x) => !x.held) ?? live.values().next().value!;
    remove(oldest.card.id, true);
  }
  if (live.size === 1) { hovering = false; stack.classList.remove('fn-hover'); } // 숨어 있던 창이 새로 뜰 때는 마우스가 올라와 있지 않은 것으로 본다
  restack();
  startTimer(l);
  layout();
}

const pause = () => {
  if (hovering) return;
  hovering = true;
  stack.classList.add('fn-hover');
  for (const l of live.values()) pauseTimer(l);
};
const resume = () => {
  if (!hovering) return;
  hovering = false;
  stack.classList.remove('fn-hover');
  for (const l of live.values()) startTimer(l);
};
stack.addEventListener('mouseenter', pause);
stack.addEventListener('mousemove', pause);
stack.addEventListener('mouseleave', resume);
document.addEventListener('mouseleave', resume);
window.setInterval(() => { for (const l of live.values()) l.time.textContent = relTime(l.card.at_ms, Date.now()); }, 30_000);

void listen<PopupCard>('popup://add', (e) => add(e.payload));
/** 화면 공유가 시작되면 떠 있는 카드를 움직임 없이 바로 치운다(Rust가 창도 함께 숨긴다) */
function clear() {
  for (const l of live.values()) if (l.timer !== null) clearTimeout(l.timer);
  live.clear();
  hovering = false;
  stack.classList.remove('fn-hover');
  stack.replaceChildren();
  void invoke('popup_layout', { height: 0 }).catch(() => {});
}

void listen('popup://clear', clear);
void listen('popup://style', (e) => applyStyle(e.payload));
void invoke('popup_style').then(applyStyle).catch(() => {});
// 창이 늦게 열렸으면 그사이 온 카드를 받아 온다
void invoke<PopupCard[]>('popup_cards').then((cards) => { for (const c of cards) add(c); layout(); }).catch(() => {});
