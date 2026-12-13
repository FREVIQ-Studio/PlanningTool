// 메신저 메시지를 이슈 설명으로 옮길 때 쓰는 글 다듬기.
import type { ChannelView, FileMeta, Message, User } from './protocol';
import { fmtDateTime } from '../lib/format';

/** 이슈 설명은 16KiB까지다(서버). 인용은 그 안에 다른 글이 들어갈 자리를 남긴다 */
export const QUOTE_BYTES_MAX = 10 * 1024;
export const ISSUE_IMAGES_MAX = 5;

/** 저장 형식의 멘션·채널 참조를 보이는 이름으로. 이슈로 옮긴 글이 사람을 다시 부르지 않게 한다 */
export function plainBody(body: string): string {
  return body.replace(/@\[([^\]\n]{1,80})\]\([^)\n]*\)/g, '@$1').replace(/#\[([^\]\n]{1,80})\]\(c:\d+\)/g, '#$1');
}

function cutBytes(s: string, max: number): { text: string; cut: boolean } {
  const enc = new TextEncoder();
  if (enc.encode(s).length <= max) return { text: s, cut: false };
  let used = 0;
  let out = '';
  for (const ch of s) {
    used += enc.encode(ch).length;
    if (used > max) break;
    out += ch;
  }
  return { text: out, cut: true };
}

/** 마크다운 인용. 줄마다 붙는 "> "까지 세어 상한 안에 든다. 본문이 없으면 null */
export function quoteMessage(m: Message, author: string): string | null {
  const body = plainBody(m.body).trim();
  if (!body) return null;
  const quoted = body.split(/\r?\n/).map((l) => `> ${l}`).join('\n');
  const { text, cut } = cutBytes(quoted, QUOTE_BYTES_MAX);
  return `> **${author}** · ${fmtDateTime(m.created_at)}\n>\n${text}${cut ? '…\n>\n> (길어서 줄였습니다. 나머지는 원문에서 보세요.)' : ''}`;
}

/** 글 제목이 있으면 제목, 없으면 본문 첫 줄 */
export function issueTitleFrom(m: Message): string {
  const line = m.title?.trim() || plainBody(m.body).split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('```')) || '';
  const chars = [...line];
  return chars.length > 80 ? `${chars.slice(0, 80).join('')}…` : line;
}

/** DM·비공개 채널의 글은 팀 전체가 보는 곳으로 자동으로 옮기지 않는다 */
export const isPublicChannel = (c: ChannelView | undefined): boolean => c?.kind === 'public';

/** 원문으로 돌아가는 줄. 채널 이름은 공개 채널만 적는다(비공개 채널 이름·DM 상대를 알리지 않는다) */
export function sourceLine(m: Message, c: ChannelView | undefined): string {
  return `원문: MSG-${m.id}${isPublicChannel(c) && c?.name ? ` (#${c.name})` : ''}`;
}

const ISSUE_IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const issueImages = (files: FileMeta[]): FileMeta[] => files.filter((f) => f.status === 'ready' && ISSUE_IMAGE.has(f.content_type)).slice(0, ISSUE_IMAGES_MAX);

export function userName(id: string | null, users: Record<string, User>): string {
  const u = id ? users[id] : undefined;
  return !u ? '알 수 없는 사용자' : u.deleted ? '삭제된 사용자' : u.display_name;
}
