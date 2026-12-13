// 패치 내역 형식. 원본은 releaseNotes.json 하나이고 앱의 "새로운 기능" 창, latest.json, GitHub 릴리스 노트가 모두 여기서 나온다.
// scripts/(Node)도 이 파일을 그대로 불러오므로 다른 파일을 import하지 않는다.

export interface NoteItem { title: string; text?: string }
export type NoteGroup = 'new' | 'improved' | 'fixed';
export interface ReleaseNote extends Record<NoteGroup, NoteItem[]> {
  /** 0.9.0 */
  version: string;
  /** 릴리스한 날(한국 시간) 2026-12-12 */
  date: string;
  /** 큰 제목 */
  title: string;
  summary?: string;
  /** images/ 안의 파일 이름과 화면 낭독기가 읽을 설명 */
  image?: { file: string; alt: string };
}

export const NOTE_GROUPS: { key: NoteGroup; label: string }[] = [
  { key: 'new', label: '새 기능' },
  { key: 'improved', label: '좋아진 점' },
  { key: 'fixed', label: '고친 것' },
];

const VERSION = /^\d+\.\d+\.\d+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const IMAGE = /^[\w-]+\.(png|jpe?g|webp)$/i;

const text = (v: unknown, max: number): string => typeof v === 'string' ? v.trim().slice(0, max) : '';

function cleanItems(v: unknown): NoteItem[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 30).flatMap((raw): NoteItem[] => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const title = text(o.title, 120);
    const body = text(o.text, 600);
    return title ? [{ title, ...(body ? { text: body } : {}) }] : [];
  });
}

/** 앱 밖에서 온 것(latest.json)도 읽는다. 형식이 틀리거나 빈 버전은 버린다 */
export function cleanReleaseNotes(raw: unknown): ReleaseNote[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 100).flatMap((v): ReleaseNote[] => {
    const o = (v ?? {}) as Record<string, unknown>;
    const version = text(o.version, 20), date = text(o.date, 10), title = text(o.title, 120), summary = text(o.summary, 600);
    if (!VERSION.test(version) || !DATE.test(date) || !title) return [];
    const note: ReleaseNote = { version, date, title, new: cleanItems(o.new), improved: cleanItems(o.improved), fixed: cleanItems(o.fixed) };
    if (!NOTE_GROUPS.some((g) => note[g.key].length)) return [];
    if (summary) note.summary = summary;
    const image = (o.image ?? null) as Record<string, unknown> | null;
    const file = text(image?.file, 120), alt = text(image?.alt, 200);
    if (IMAGE.test(file) && alt) note.image = { file, alt };
    return [note];
  });
}

// 팀원이 읽는 글에 들어가면 안 되는 개발 표현
const JARGON: [RegExp, string][] = [
  [/#\d+/, '이슈·PR 번호'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/, '커밋 번호'],
  [/\b(PR|RPC|API|DB|SQL|CSP|Supabase|LiveKit|WebSocket|Edge Function|Rust|React)\b/i, '개발 용어'],
  [/커밋|머지|마이그레이션|리팩터|스키마|엔드포인트/, '개발 용어'],
];

/** 릴리스 전 검사. 고칠 점을 문장으로 돌려준다(없으면 빈 배열). images: images/ 폴더의 파일 이름 */
export function releaseNoteProblems(raw: unknown, version: string, images: string[]): string[] {
  if (!Array.isArray(raw)) return ['releaseNotes.json이 배열이 아닙니다.'];
  const problems: string[] = [];
  const seen = new Set<string>();
  let prev: string | null = null;
  const num = (v: string) => v.split('.').reduce((n, p) => n * 10000 + Number(p), 0);
  raw.forEach((v, i) => {
    const o = (v ?? {}) as Record<string, unknown>;
    const ver = typeof o.version === 'string' ? o.version : '';
    const at = ver || `${i + 1}번째 항목`;
    if (!VERSION.test(ver)) { problems.push(`${at}: version은 0.9.0처럼 적습니다.`); return; }
    if (seen.has(ver)) problems.push(`${at}: 같은 버전이 두 번 있습니다.`);
    seen.add(ver);
    if (prev && num(ver) > num(prev)) problems.push(`${at}: 새 버전이 위에 오게 적습니다.`);
    prev = ver;
    if (typeof o.date !== 'string' || !DATE.test(o.date)) problems.push(`${at}: date는 2026-12-12처럼 적습니다.`);
    if (!text(o.title, 120)) problems.push(`${at}: 큰 제목(title)이 비어 있습니다.`);
    let count = 0;
    for (const { key, label } of NOTE_GROUPS) {
      if (!Array.isArray(o[key])) { problems.push(`${at}: ${label}(${key})은 목록이어야 합니다. 없으면 []로 둡니다.`); continue; }
      count += (o[key] as unknown[]).length;
      if (cleanItems(o[key]).length !== (o[key] as unknown[]).length) problems.push(`${at}: ${label}(${key})에 제목이 빈 항목이 있습니다.`);
    }
    if (!count) problems.push(`${at}: 패치 내역이 비어 있습니다. 새 기능·좋아진 점·고친 것 중 하나는 적습니다.`);
    if (o.image !== undefined) {
      const image = (o.image ?? {}) as Record<string, unknown>;
      if (typeof image.file !== 'string' || !IMAGE.test(image.file) || !images.includes(image.file)) problems.push(`${at}: 이미지 파일이 app/src/whatsnew/images에 없습니다.`);
      if (!text(image.alt, 200)) problems.push(`${at}: 이미지 설명(alt)이 비어 있습니다.`);
    }
    const all = JSON.stringify([o.title, o.summary, o.new, o.improved, o.fixed]);
    for (const [re, what] of JARGON) {
      const hit = re.exec(all);
      if (hit) problems.push(`${at}: "${hit[0]}"은(는) ${what}입니다. 팀원이 읽는 쉬운 말로 바꿉니다.`);
    }
  });
  if (!seen.has(version)) problems.push(`${version}: 패치 내역이 없습니다. app/src/whatsnew/releaseNotes.json 맨 위에 이 버전을 적습니다.`);
  return problems;
}

/** GitHub 릴리스 노트와 latest.json의 notes */
export function releaseNoteMarkdown(note: ReleaseNote, imageBase = ''): string {
  const out = [`**${note.title}**`];
  if (note.summary) out.push(note.summary);
  if (note.image && imageBase) out.push(`![${note.image.alt}](${imageBase}/${note.image.file})`);
  for (const { key, label } of NOTE_GROUPS) {
    if (note[key].length) out.push(`## ${label}\n\n${note[key].map((i) => `- **${i.title}**${i.text ? `: ${i.text}` : ''}`).join('\n')}`);
  }
  return `${out.join('\n\n')}\n`;
}
