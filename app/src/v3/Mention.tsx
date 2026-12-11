// v0.3 멘션: "@이름"을 입력하면 자동완성 목록이 뜨고 ↑↓·Enter·Tab·클릭으로 고른다(슬랙 방식).
// v0.3.4: 한글 조합 중(예: "@ㄱ", "@기")에도 후보를 찾는다(자모 단위 비교). 조합 중 ↑↓로 고를 수 있고,
//         조합을 끝내는 Enter는 선택·전송으로 처리하지 않는다. 선택하면 "@검색어" 자리만 바꾼다(커서가 움직여도 글자를 잃지 않음).
// 입력창에는 "@이름"만 보이고, 저장할 때 서버 규칙(@[이름](사용자 id))으로 바꾼다. 서버가 이 형식으로 알림 대상을 찾는다.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Avatar } from '../components/ui/index';

export interface Mentionable { id: string; display_name: string; is_ai?: boolean }

const ENCODED = /@\[([^\]\r\n]{1,200})\]\(([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\)/gi;
const cleanName = (name: string) => name.replace(/[[\]\r\n]/g, ' ').trim();

// 이름 뒤가 끝·공백·문장부호이거나 호칭·조사(님, 씨, 에게…)이면 이름이 끝난 것으로 본다
const SUFFIX = /^(?:님|씨|께|에게|한테|이|가|은|는|을|를|도|의|과|와|아|야)(?![\p{L}\p{N}_])/u;
function endsName(after: string) {
  return !after || !/[\p{L}\p{N}_]/u.test(after[0]) || SUFFIX.test(after);
}

// 입력한 "@이름"을 저장 형식으로 바꾼다. 긴 이름부터 맞춰 "@김민"과 "@김민성"을 구분한다.
// picked(자동완성으로 고른 이름 → id)가 있으면 같은 이름이 여럿이어도 그 사람으로 정한다.
export function encodeMentions(text: string, members: Mentionable[], picked: Record<string, string> = {}): string {
  const byName = new Map<string, string>();
  for (const m of members) {
    const n = cleanName(m.display_name);
    if (n && !byName.has(n)) byName.set(n, m.id);
  }
  for (const [n, id] of Object.entries(picked)) byName.set(n, id);
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  if (!names.length) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const prev = i === 0 ? ' ' : text[i - 1];
    if (text[i] === '@' && /[\s(（,.:;!?'"“‘]/.test(prev) && text[i + 1] !== '[') {
      const rest = text.slice(i + 1);
      const name = names.find((n) => rest.startsWith(n) && endsName(rest.slice(n.length)));
      if (name) {
        out += `@[${name}](${byName.get(name)})`;
        i += 1 + name.length;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

// 저장 형식을 입력창용 "@이름"으로 되돌린다(수정할 때)
export function decodeMentions(body: string): { text: string; picked: Record<string, string> } {
  const picked: Record<string, string> = {};
  const text = body.replace(ENCODED, (_m, name: string, id: string) => { picked[name] = id; return `@${name}`; });
  return { text, picked };
}

// 본문 표시: 멘션은 강조한 "@이름"으로 보인다(HTML 대입 없이 React 노드로)
export function MentionText({ body }: { body: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of body.matchAll(ENCODED)) {
    if (m.index! > last) parts.push(body.slice(last, m.index));
    parts.push(<span key={m.index} className="v3-mention" data-user-id={m[2]}>@{m[1]}</span>);
    last = m.index! + m[0].length;
  }
  if (last < body.length) parts.push(body.slice(last));
  return <>{parts}</>;
}

// 커서 앞 "@검색어"를 찾는다. 이메일(a@b)처럼 앞이 글자면 멘션이 아니다.
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s(（,.:;!?'"“‘])@([^\s@[\]()]{0,30})$/u.exec(before);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

// ── 한글 자모 비교 ──────────────────────────────────────────
// 완성형 음절을 호환 자모로 풀어 "@ㄱ", "@기"(조합 중)도 "김민성"과 맞는다. 겹받침·겹모음도 낱자로 푼다.
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JUNG = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅗㅏ', 'ㅗㅐ', 'ㅗㅣ', 'ㅛ', 'ㅜ', 'ㅜㅓ', 'ㅜㅔ', 'ㅜㅣ', 'ㅠ', 'ㅡ', 'ㅡㅣ', 'ㅣ'];
const JONG = ['', 'ㄱ', 'ㄲ', 'ㄱㅅ', 'ㄴ', 'ㄴㅈ', 'ㄴㅎ', 'ㄷ', 'ㄹ', 'ㄹㄱ', 'ㄹㅁ', 'ㄹㅂ', 'ㄹㅅ', 'ㄹㅌ', 'ㄹㅍ', 'ㄹㅎ', 'ㅁ', 'ㅂ', 'ㅂㅅ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const COMPOUND: Record<string, string> = {
  ㄳ: 'ㄱㅅ', ㄵ: 'ㄴㅈ', ㄶ: 'ㄴㅎ', ㄺ: 'ㄹㄱ', ㄻ: 'ㄹㅁ', ㄼ: 'ㄹㅂ', ㄽ: 'ㄹㅅ', ㄾ: 'ㄹㅌ', ㄿ: 'ㄹㅍ', ㅀ: 'ㄹㅎ', ㅄ: 'ㅂㅅ',
  ㅘ: 'ㅗㅏ', ㅙ: 'ㅗㅐ', ㅚ: 'ㅗㅣ', ㅝ: 'ㅜㅓ', ㅞ: 'ㅜㅔ', ㅟ: 'ㅜㅣ', ㅢ: 'ㅡㅣ',
};

export function toJamo(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC').toLocaleLowerCase()) {
    const code = ch.charCodeAt(0) - 0xac00;
    if (code >= 0 && code < 11172) {
      out += CHO[Math.floor(code / 588)] + JUNG[Math.floor((code % 588) / 28)] + JONG[code % 28];
    } else {
      out += COMPOUND[ch] ?? ch;
    }
  }
  return out;
}

const choseong = (text: string) => [...text.normalize('NFC')].map((ch) => {
  const code = ch.charCodeAt(0) - 0xac00;
  return code >= 0 && code < 11172 ? CHO[Math.floor(code / 588)] : ch.toLocaleLowerCase();
}).join('');
const ONLY_CHO = /^[ㄱ-ㅎ]+$/;

// 검색어와 이름이 맞으면 점수(작을수록 앞), 아니면 null. 앞부분 일치 → 중간 일치 → 초성 일치 순.
export function mentionScore(name: string, query: string): number | null {
  if (!query) return 0;
  const n = toJamo(name);
  const q = toJamo(query);
  if (n.startsWith(q)) return 0;
  if (n.includes(q)) return 1;
  if (ONLY_CHO.test(query)) {
    const c = choseong(name);
    if (c.startsWith(query)) return 2;
    if (c.includes(query)) return 3;
  }
  return null;
}

export function filterMentionables(members: Mentionable[], query: string, limit = 8): Mentionable[] {
  return members
    .map((m) => ({ m, score: mentionScore(m.display_name, query) }))
    .filter((x): x is { m: Mentionable; score: number } => x.score !== null)
    .sort((a, b) => a.score - b.score || a.m.display_name.localeCompare(b.m.display_name, 'ko'))
    .slice(0, limit)
    .map((x) => x.m);
}

export function MentionInput({ value, onChange, members, multiline = true, enterSends = false, imeEnterSends = false, onSubmit, picked, onPick, label, ...rest }: {
  value: string; onChange: (v: string) => void; members: Mentionable[]; multiline?: boolean;
  // v0.5.5: 여러 줄 입력에서도 Enter로 보내고 Shift+Enter로 줄을 바꾼다(슬랙 방식)
  enterSends?: boolean;
  // 0.6.2 메신저: 한글 조합 중에 누른 Enter도 "보내기"로 본다. 조합이 확정된 뒤에 보낸다(마지막 글자를 잃거나 겹치지 않게).
  // 꺼져 있으면 조합을 확정하는 Enter와 그 직후 따라오는 Enter는 아무 일도 하지 않는다(그 Enter가 줄을 바꿀 수 있다).
  imeEnterSends?: boolean;
  onSubmit?: () => void; picked: Record<string, string>; onPick: (p: Record<string, string>) => void; label: string;
  rows?: number; placeholder?: string; maxLength?: number; disabled?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const [q, setQ] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const composing = useRef(false);
  const composeEndAt = useRef(-Infinity);
  // imeEnterSends: 조합 중 Enter로 보내기를 예약했는지, 보낸 직후 따라오는 Enter를 삼킬 기한
  const sendAfterCompose = useRef(false);
  const swallowEnterUntil = useRef(-Infinity);
  const afterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  useEffect(() => () => { if (afterTimer.current) clearTimeout(afterTimer.current); }, []);
  const sendReserved = () => {
    if (!sendAfterCompose.current) return;
    sendAfterCompose.current = false;
    if (afterTimer.current) { clearTimeout(afterTimer.current); afterTimer.current = null; }
    swallowEnterUntil.current = performance.now() + 150;
    submitRef.current?.();
  };
  const options = useMemo(() => (q ? filterMentionables(members, q.query) : []), [q, members]);
  const open = !!q && options.length > 0;
  const current = open ? Math.min(active, options.length - 1) : 0;

  // 고른 항목이 목록 밖에 있으면 보이게 스크롤
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${current}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [open, current]);

  const sync = (text: string, caret: number) => {
    const next = mentionQuery(text, caret);
    setQ((prev) => {
      if (!next || next.query !== prev?.query || next.start !== prev?.start) setActive(0);
      return next;
    });
  };
  const syncFromBox = () => {
    const el = ref.current;
    if (el) sync(el.value, el.selectionStart ?? el.value.length);
  };

  const choose = (m: Mentionable) => {
    if (!q) return;
    const name = cleanName(m.display_name) || '팀원';
    const el = ref.current;
    // "@검색어" 자리만 바꾼다. 조합 중 방향키로 커서가 움직였어도 뒤 글자를 잃지 않는다.
    const text = el?.value ?? value;
    const end = Math.min(text.length, q.start + 1 + q.query.length);
    const tail = text.slice(end);
    const next = `${text.slice(0, q.start)}@${name}${tail.startsWith(' ') ? '' : ' '}${tail}`;
    onChange(next);
    onPick({ ...picked, [name]: m.id });
    setQ(null);
    const pos = q.start + name.length + 2;
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(pos, pos); });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const imeBusy = composing.current || e.nativeEvent.isComposing || e.keyCode === 229;
    // 조합 중에는 key가 "Process"로 오는 WebView가 있어 물리 키(code)로 본다
    const key = e.key === 'Process' || e.key === 'Unidentified' ? e.nativeEvent.code : e.key;
    if (open) {
      // 조합 중이어도 ↑↓는 목록을 움직인다(첫 한글을 쓰는 중에 바로 고를 수 있게)
      if (key === 'ArrowDown') { e.preventDefault(); setActive((current + 1) % options.length); return; }
      if (key === 'ArrowUp') { e.preventDefault(); setActive((current - 1 + options.length) % options.length); return; }
    }
    if (imeEnterSends && onSubmit && key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !open) {
      // 조합 중 Enter: 기본 동작(조합 확정)은 그대로 두고, 확정된 뒤에 보낸다
      if (imeBusy) { sendAfterCompose.current = true; return; }
      // 조합이 끝나며 따라오는 Enter(WebView2): 줄바꿈을 막고 예약한 보내기를 지금 한다
      if (sendAfterCompose.current) { e.preventDefault(); sendReserved(); return; }
      if (performance.now() < swallowEnterUntil.current) { e.preventDefault(); return; }
    }
    // 한글 조합 중 Enter·Tab은 조합 확정이므로 가로채지 않는다. 조합이 막 끝난 직후 같은 키도 무시한다(WebView 차이).
    if (imeBusy || e.timeStamp - composeEndAt.current < 30) return;
    if (open) {
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(options[current]); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setQ(null); return; }
    }
    if (onSubmit && e.key === 'Enter' && (!multiline || enterSends ? !e.shiftKey : (e.ctrlKey || e.metaKey))) { e.preventDefault(); onSubmit(); }
  };

  const common = {
    ref, value, 'aria-label': label, role: 'combobox', 'aria-expanded': open, 'aria-autocomplete': 'list' as const,
    'aria-controls': open ? listId : undefined,
    'aria-activedescendant': open ? `${listId}-${current}` : undefined,
    onChange: (e: { target: { value: string; selectionStart: number | null } }) => { onChange(e.target.value); sync(e.target.value, e.target.selectionStart ?? e.target.value.length); },
    onKeyDown,
    // 조합 중 글자도 검색어로 쓴다(onChange가 늦는 환경 대비). 조합이 끝나면 확정 글자로 다시 맞춘다.
    onCompositionStart: () => { composing.current = true; },
    onCompositionUpdate: () => { requestAnimationFrame(syncFromBox); },
    onCompositionEnd: (e: { timeStamp: number }) => {
      composing.current = false; composeEndAt.current = e.timeStamp; requestAnimationFrame(syncFromBox);
      // 따라오는 Enter가 없는 환경: 확정 글자가 반영된 뒤 예약한 보내기를 한다
      if (sendAfterCompose.current) { if (afterTimer.current) clearTimeout(afterTimer.current); afterTimer.current = setTimeout(sendReserved, 60); }
    },
    onClick: (e: { currentTarget: { value: string; selectionStart: number | null } }) => sync(e.currentTarget.value, e.currentTarget.selectionStart ?? 0),
    onBlur: () => setTimeout(() => setQ(null), 150),
    ...rest,
  };
  return <div className="v3-mention-wrap">
    {multiline ? <textarea {...common} /> : <input {...common} />}
    {open && <ul className="v3-mention-pop" role="listbox" id={listId} aria-label="멘션할 팀원" ref={listRef}>
      {options.map((m, i) => <li key={m.id} id={`${listId}-${i}`} data-index={i} role="option" aria-selected={i === current}
        className={i === current ? 'v3-active' : ''} onMouseDown={(e) => { e.preventDefault(); choose(m); }} onMouseMove={() => { if (i !== current) setActive(i); }}>
        <Avatar name={m.display_name} /> <span>{m.display_name}</span>{m.is_ai && <span className="badge info ai-badge">AI</span>}
      </li>)}
    </ul>}
  </div>;
}
