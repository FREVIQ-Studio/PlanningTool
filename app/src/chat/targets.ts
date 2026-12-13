// 갈 곳·보낼 곳 찾기: 들어간 채널, DM, 아직 DM이 없는 사람. 초성·부분 일치, "#"는 채널만, "@"는 DM·사람만.
import { mentionScore } from '../v3/Mention';
import type { ChannelView } from './protocol';
import { channelTitle, type ChatData } from './store';

export interface ChatTarget {
  key: string;
  type: 'channel' | 'dm' | 'person';
  title: string;
  channel?: ChannelView;
  /** person: 고르면 DM을 연다 */
  userId?: string;
  unread: number;
}

export function chatTargets(d: ChatData): ChatTarget[] {
  const out: ChatTarget[] = [];
  const withDm = new Set<string>();
  for (const c of Object.values(d.channels)) {
    if (!c.me || c.archived_at) continue;
    const dm = c.kind === 'dm' || c.kind === 'group_dm';
    if (c.kind === 'dm') for (const u of c.dm_user_ids) withDm.add(u);
    out.push({ key: `c${c.id}`, type: dm ? 'dm' : 'channel', title: channelTitle(c, d.users, d.me?.id), channel: c, unread: c.me.unread_count });
  }
  for (const u of Object.values(d.users)) {
    if (u.deleted || u.status !== 'active' || u.id === d.me?.id || withDm.has(u.id)) continue;
    out.push({ key: `u${u.id}`, type: 'person', title: u.display_name, userId: u.id, unread: 0 });
  }
  return out;
}

const squash = (s: string) => s.replace(/[\s_\-·.]+/g, '');

export function scoreTarget(title: string, q: string): number | null {
  if (!q) return 0;
  const a = mentionScore(title, q);
  if (a !== null) return a;
  // "전투-기획"을 "전투기획"이나 "ㅈㅌㄱㅎ"으로도 찾는다
  const s = squash(q);
  const b = s ? mentionScore(squash(title), s) : null;
  return b === null ? null : b + 0.5;
}

export function findTargets(list: ChatTarget[], query: string, limit = 8): ChatTarget[] {
  const raw = query.normalize('NFC').trim();
  const prefix = raw.startsWith('#') ? '#' : raw.startsWith('@') ? '@' : '';
  const q = prefix ? raw.slice(1).trim() : raw;
  return list
    .filter((t) => (prefix === '#' ? t.type === 'channel' : prefix === '@' ? t.type !== 'channel' : true))
    .map((t) => ({ t, score: scoreTarget(t.title, q) }))
    .filter((x): x is { t: ChatTarget; score: number } => x.score !== null)
    .sort((a, b) => a.score - b.score
      || Number(b.t.unread > 0) - Number(a.t.unread > 0)
      || Number(!!b.t.channel?.me?.starred) - Number(!!a.t.channel?.me?.starred)
      || Number(a.t.type === 'person') - Number(b.t.type === 'person')
      || a.t.title.localeCompare(b.t.title, 'ko'))
    .slice(0, limit)
    .map((x) => x.t);
}
