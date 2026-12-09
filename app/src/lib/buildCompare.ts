// 빌드 비교·패치 노트 (v0.4.0). 기준 빌드(이전)와 대상 빌드(이번)의 항목을 짝지어 추가·제외·이관·버전 변경을 만든다.
import { DISCIPLINE } from './format';
import type { BuildItem } from './types';

export interface VersionNote { id?: number; document_id: number; version_no: number; publish_note: string | null; title: string }
export interface ItemPair { base: BuildItem; target: BuildItem }
export interface BuildComparison {
  added: BuildItem[];
  removed: BuildItem[];
  changed: (ItemPair & { from: number | null; to: number | null })[];
  same: ItemPair[];
  outdated: BuildItem[];
}

// 짝짓기 순서: 이관 관계(carried_from/carried_to) → 같은 기획서 → 같은 제목·직군
export function compareBuilds(base: BuildItem[], target: BuildItem[]): BuildComparison {
  const usedBase = new Set<number>();
  const pairs: ItemPair[] = [];
  const rest: BuildItem[] = [];
  const baseById = new Map(base.map((i) => [i.id, i]));
  for (const t of target) {
    const b = (t.carried_from_item_id && baseById.get(t.carried_from_item_id)) || base.find((x) => x.carried_to_item_id === t.id);
    if (b && !usedBase.has(b.id)) { usedBase.add(b.id); pairs.push({ base: b, target: t }); } else rest.push(t);
  }
  const added: BuildItem[] = [];
  for (const t of rest) {
    const b = (t.document_id && base.find((x) => !usedBase.has(x.id) && x.document_id === t.document_id))
      || base.find((x) => !usedBase.has(x.id) && x.title.trim() === t.title.trim() && x.discipline === t.discipline);
    if (b) { usedBase.add(b.id); pairs.push({ base: b, target: t }); } else added.push(t);
  }
  const removed = base.filter((b) => !usedBase.has(b.id));
  const changed: BuildComparison['changed'] = [];
  const same: ItemPair[] = [];
  for (const p of pairs) {
    const from = p.base.pinned_version_no, to = p.target.pinned_version_no;
    if (from !== to || p.base.document_id !== p.target.document_id) changed.push({ ...p, from, to }); else same.push(p);
  }
  const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title);
  return {
    added: added.sort(byTitle), removed: removed.sort(byTitle),
    changed: changed.sort((a, b) => byTitle(a.target, b.target)), same: same.sort((a, b) => byTitle(a.target, b.target)),
    outdated: target.filter((t) => t.is_outdated && t.document_id && t.latest_published_rev_id && t.status !== 'carried_over').sort(byTitle),
  };
}

// 변경 사이에 확정된 버전들의 확정 사유 (from < v <= to)
export function notesBetween(notes: VersionNote[], documentId: number | null, from: number | null, to: number | null): VersionNote[] {
  if (!documentId || to === null) return [];
  return notes.filter((n) => n.document_id === documentId && n.version_no > (from ?? 0) && n.version_no <= to)
    .sort((a, b) => a.version_no - b.version_no);
}

const disc = (i: BuildItem) => DISCIPLINE[i.discipline] ?? i.discipline;
const ref = (i: BuildItem) => i.document_id ? ` — DOC-${i.document_id}${i.pinned_version_no ? `@v${i.pinned_version_no}` : ''}` : '';
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export function patchNotesMarkdown(baseName: string, targetName: string, c: BuildComparison, notes: VersionNote[], at = new Date()): string {
  const out: string[] = [`# Build ${targetName} 패치 노트`, '', `기준: Build ${baseName} · 작성 ${at.toISOString().slice(0, 10)}`, ''];
  out.push(`## 추가 (${c.added.length})`, '');
  for (const i of c.added) out.push(`- [${disc(i)}] ${i.title}${ref(i)}`);
  if (!c.added.length) out.push('- 없음');
  out.push('', `## 변경 (${c.changed.length})`, '');
  for (const p of c.changed) {
    const docChanged = p.base.document_id !== p.target.document_id;
    out.push(`- [${disc(p.target)}] ${p.target.title}: ${docChanged ? `기획서 교체 → DOC-${p.target.document_id ?? '-'}` : `DOC-${p.target.document_id}`} ${p.from ? `v${p.from}` : '미고정'} → ${p.to ? `v${p.to}` : '미고정'}`);
    if (!docChanged) for (const n of notesBetween(notes, p.target.document_id, p.from, p.to)) out.push(`  - v${n.version_no}: ${n.publish_note ? oneLine(n.publish_note) : '(확정 사유 없음)'}`);
  }
  if (!c.changed.length) out.push('- 없음');
  out.push('', `## 그대로 이어짐 (${c.same.length})`, '');
  for (const p of c.same) out.push(`- [${disc(p.target)}] ${p.target.title}${ref(p.target)}`);
  if (!c.same.length) out.push('- 없음');
  out.push('', `## 제외 (${c.removed.length})`, '');
  for (const i of c.removed) out.push(`- [${disc(i)}] ${i.title}${ref(i)}`);
  if (!c.removed.length) out.push('- 없음');
  return out.join('\n') + '\n';
}
