// 언급된 대화: 원문으로 가는 경로, 인용한 줄, 스레드 답글 짚기
import { useEffect } from 'react';
import { useSearchParams } from 'react-router';
import type { Message } from './protocol';
import type { ChatController } from './controller';
import type { ThreadState } from './store';

export type RefTarget = { kind: 'doc' | 'item' | 'issue'; id: number; version?: number };

const PREFIX = { doc: 'DOC', item: 'ITEM', issue: 'ISSUE' } as const;
export const refCode = (t: { kind: RefTarget['kind']; id: number }): string => `${PREFIX[t.kind]}-${t.id}`;

/** 원문 경로. 답글은 스레드를 열고 그 답글을 짚는다(r). 포스트형 글은 글 화면(t)을 연다 */
export function messagePath(m: Pick<Message, 'id' | 'channel_id' | 'thread_root_id'>, forum: boolean): string {
  const base = `/chat/c/${m.channel_id}`;
  if (m.thread_root_id) return `${base}?m=${m.thread_root_id}&t=${m.thread_root_id}&r=${m.id}`;
  return forum ? `${base}?t=${m.id}` : `${base}?m=${m.id}`;
}

/** 코드를 인용한 줄. 없으면(제목에만 있거나 표기가 다르면) 본문 첫 줄 */
export function quotedLine(body: string, code: string, max = 160): string {
  const lines = body
    .replace(/@\[([^\]\n]+)\]\([^)\n]*\)/g, '@$1')
    .replace(/#\[([^\]\n]+)\]\(c:\d+\)/g, '#$1')
    .split('\n').map((l) => l.trim()).filter(Boolean);
  const re = new RegExp(`(?<![\\w@-])${code}(?![\\w-])`, 'i');
  const i = lines.findIndex((l) => re.test(l));
  const line = lines[Math.max(i, 0)] ?? '';
  const at = line.search(re);
  // 긴 줄은 코드가 보이도록 앞을 자른다
  const from = at > max - 40 ? at - 40 : 0;
  const cut = line.slice(from, from + max);
  return `${from ? '…' : ''}${cut}${from + max < line.length ? '…' : ''}`;
}

/** 주소의 r(답글)을 스레드에서 찾아 화면에 두고 그 ID를 준다. 아직 안 읽은 쪽이면 이어서 읽는다 */
export function useFocusReply(ctl: ChatController, rootId: number, t: ThreadState | undefined): number | null {
  const [sp] = useSearchParams();
  const id = Number(sp.get('r')) || null;
  const last = t?.replies[t.replies.length - 1]?.id;
  const found = !!id && !!t?.replies.some((m) => m.id === id);
  useEffect(() => {
    if (!id || !last) return;
    if (found) document.querySelector(`.chat-thread [data-message-id="${id}"]`)?.scrollIntoView?.({ block: 'center' });
    else if (t?.hasMore && last < id) void ctl.loadReplies(rootId, true).catch(() => {});
  }, [id, found, last]); // eslint-disable-line react-hooks/exhaustive-deps
  return id;
}
