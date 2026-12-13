import { Lexer } from 'marked';

export type Source = { docId: string; revision?: string; blockId?: string };
export type DraftTarget = { id: number; base: number; title: string; scene?: string };
export type Request = { target?: DraftTarget; task: string; prompt: string; signal?: AbortSignal };
export interface StudioContext {
  readonly chat?: boolean;
  readonly providerLabel?: string;
  readonly aiTarget?: string;
  readonly canEdit?: boolean;
  reportDirty?(dirty: boolean): void;
  generate(request: Request): Promise<string>;
  openSource(ref: Source): void;
  notify(message: string): void;
}
export function reference(id: Panel, ref: Source): Source {
  if (!ref.revision || !/^[1-9]\d*$/.test(ref.revision)) return ref;
  return { ...ref, revision: (id === 'search' ? 'v' : 'r') + ref.revision };
}
export const labels = {
  source: '기획서',
  search: '검색 · 질문',
  knowledge: '위키 · 분석',
  story: '집필 · 미디어',
  assistant: 'AI 연결',
};
export type Panel = keyof typeof labels;
export const zones = ['left', 'right', 'bottom'] as const;
export type Zone = (typeof zones)[number];
export type Layout = {
  tabs: Record<Zone, Panel[]>;
  active: Partial<Record<Zone, Panel>>;
  width: number;
  height: number;
};

export function restore(panels: Panel[], json?: string | null): Layout {
  let raw: Layout | undefined;
  try {
    raw = JSON.parse(json || 'null');
  } catch {
    /* damaged preferences */
  }
  const left = new Set(panels);
  const bounded = (n: unknown, fallback: number) =>
    typeof n === 'number' && n >= 20 && n <= 80 ? n : fallback;
  const layout: Layout = {
    tabs: { left: [], right: [], bottom: [] },
    active: {},
    width: bounded(raw?.width, 45),
    height: bounded(raw?.height, 68),
  };
  for (const zone of zones) {
    const saved = raw?.tabs?.[zone];
    if (Array.isArray(saved)) layout.tabs[zone] = saved.filter((id) => left.delete(id));
  }
  for (const id of left) layout.tabs[id === 'source' ? 'left' : 'right'].push(id);
  for (const zone of zones) {
    const active = raw?.active?.[zone];
    layout.active[zone] = active && layout.tabs[zone].includes(active) ? active : layout.tabs[zone][0];
  }
  return layout;
}

export function move(layout: Layout, id: Panel, zone: Zone, before?: Panel): Layout {
  if (id === before) return layout;
  const next = structuredClone(layout);
  for (const key of zones) {
    const list = (next.tabs[key] = next.tabs[key].filter((i) => i !== id));
    if (next.active[key] === id) next.active[key] = list[0];
  }
  const list = next.tabs[zone];
  const index = before ? list.indexOf(before) : -1;
  list.splice(index < 0 ? list.length : index, 0, id);
  next.active[zone] = id;
  return next;
}

// Match pt doc blocks, including repeated heading paths.
export function paragraphs(input: string) {
  const src = input.replace(/\r\n?/g, '\n');
  const out: { id: string; raw: string }[] = [];
  const stack: { text: string; depth: number }[] = [];
  const counts = new Map<string, number>();
  function append(raw: string) {
    const key = stack.map((h) => h.text).join('/');
    const n = counts.get(key) ?? 0;
    if (raw.trim()) counts.set(key, n + 1);
    out.push({ id: raw.trim() ? key + '#' + n : '', raw });
  }
  let pos = 0;
  for (const token of new Lexer({ gfm: true }).lex(src)) {
    const i = src.indexOf(token.raw, pos);
    if (i < 0) return [{ id: '', raw: src }];
    if (i > pos) append(src.slice(pos, i));
    if (token.type === 'heading') {
      while (stack.length && stack.at(-1)!.depth >= token.depth) stack.pop();
      stack.push({ text: token.text.trim(), depth: token.depth });
    }
    append(token.raw);
    pos = i + token.raw.length;
  }
  if (pos < src.length) append(src.slice(pos));
  return out;
}
