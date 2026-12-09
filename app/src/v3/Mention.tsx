// v0.3 멘션: "@이름"을 입력하면 자동완성 목록이 뜨고 ↑↓·Enter·Tab·클릭으로 고른다(슬랙 방식).
// 입력창에는 "@이름"만 보이고, 저장할 때 서버 규칙(@[이름](사용자 id))으로 바꾼다. 서버가 이 형식으로 알림 대상을 찾는다.
import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Avatar } from '../components/ui/index';

export interface Mentionable { id: string; display_name: string }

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

export function MentionInput({ value, onChange, members, multiline = true, onSubmit, picked, onPick, label, ...rest }: {
  value: string; onChange: (v: string) => void; members: Mentionable[]; multiline?: boolean;
  onSubmit?: () => void; picked: Record<string, string>; onPick: (p: Record<string, string>) => void; label: string;
  rows?: number; placeholder?: string; maxLength?: number; disabled?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const listId = useId();
  const [q, setQ] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const options = useMemo(() => {
    if (!q) return [];
    const needle = q.query.toLocaleLowerCase();
    return members.filter((m) => m.display_name.toLocaleLowerCase().includes(needle))
      .sort((a, b) => Number(!a.display_name.toLocaleLowerCase().startsWith(needle)) - Number(!b.display_name.toLocaleLowerCase().startsWith(needle))
        || a.display_name.localeCompare(b.display_name, 'ko'))
      .slice(0, 8);
  }, [q, members]);
  const open = !!q && options.length > 0;

  const sync = (text: string, caret: number) => {
    const next = mentionQuery(text, caret);
    setQ(next);
    if (!next || next.query !== q?.query) setActive(0);
  };

  const choose = (m: Mentionable) => {
    if (!q) return;
    const name = cleanName(m.display_name) || '팀원';
    const el = ref.current;
    const caret = el?.selectionStart ?? value.length;
    const next = `${value.slice(0, q.start)}@${name} ${value.slice(caret)}`;
    onChange(next);
    onPick({ ...picked, [name]: m.id });
    setQ(null);
    const pos = q.start + name.length + 2;
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(pos, pos); });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // 한글 조합 중 Enter는 조합 확정이므로 가로채지 않는다
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (open) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % options.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + options.length) % options.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(options[active]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setQ(null); return; }
    }
    if (onSubmit && e.key === 'Enter' && (!multiline ? !e.shiftKey : (e.ctrlKey || e.metaKey))) { e.preventDefault(); onSubmit(); }
  };

  const common = {
    ref, value, 'aria-label': label, role: 'combobox', 'aria-expanded': open, 'aria-autocomplete': 'list' as const,
    'aria-controls': open ? listId : undefined,
    'aria-activedescendant': open ? `${listId}-${active}` : undefined,
    onChange: (e: { target: { value: string; selectionStart: number | null } }) => { onChange(e.target.value); sync(e.target.value, e.target.selectionStart ?? e.target.value.length); },
    onKeyDown,
    onClick: (e: { currentTarget: { value: string; selectionStart: number | null } }) => sync(e.currentTarget.value, e.currentTarget.selectionStart ?? 0),
    onBlur: () => setTimeout(() => setQ(null), 150),
    ...rest,
  };
  return <div className="v3-mention-wrap">
    {multiline ? <textarea {...common} /> : <input {...common} />}
    {open && <ul className="v3-mention-pop" role="listbox" id={listId} aria-label="멘션할 팀원">
      {options.map((m, i) => <li key={m.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
        className={i === active ? 'v3-active' : ''} onMouseDown={(e) => { e.preventDefault(); choose(m); }} onMouseEnter={() => setActive(i)}>
        <Avatar name={m.display_name} /> <span>{m.display_name}</span>
      </li>)}
    </ul>}
  </div>;
}
