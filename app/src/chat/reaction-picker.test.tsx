// 반응 선택기가 메시지 목록(넘침을 자르는 스크롤 영역)에 잘리지 않는지: body에 띄우고 창 안에 둔다(0.6.1).
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Reactions } from './MessageParts';
import { placePopover } from '../v055/EmojiPicker';
import type { Message, User } from './protocol';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const ME = '11111111-1111-4111-8111-111111111111';
const TS = '2026-12-11T05:00:00.000Z';
const users: Record<string, User> = { [ME]: { id: ME, display_name: '나', role: 'editor', status: 'active', job: null, is_ai: false, delegate_id: null, deleted: false } };
const m: Message = {
  id: 1, channel_id: 1, seq: 1, thread_root_id: null, user_id: ME, kind: 'user', body: 'hi', client_msg_id: null, via: null, is_ai: false,
  created_at: TS, edited_at: null, deleted_at: null, reply_count: 0, last_reply_at: null, mentions: [], files: [],
  reactions: [{ emoji: '👍', count: 1, user_ids: [ME] }], title: null,
};
const size = { width: 262, height: 178 };
const view = { width: 1000, height: 700 };

describe('placePopover', () => {
  it('버튼 위에 둔다(오른쪽 맞춤)', () => {
    expect(placePopover({ top: 400, bottom: 426, left: 700, right: 726 }, size, view)).toEqual({ top: 400 - 6 - 178, left: 726 - 262 });
  });
  it('맨 위 메시지에서 위가 모자라면 아래로 내린다', () => {
    expect(placePopover({ top: 60, bottom: 86, left: 700, right: 726 }, size, view).top).toBe(86 + 6);
  });
  it('왼쪽·오른쪽 창 밖으로 나가지 않는다', () => {
    expect(placePopover({ top: 400, bottom: 426, left: 20, right: 46 }, size, view).left).toBe(8);
    expect(placePopover({ top: 400, bottom: 426, left: 1200, right: 1226 }, size, view).left).toBe(1000 - 8 - 262);
  });
  it('위아래 모두 모자라면 창 안에 들어오게 붙인다', () => {
    const p = placePopover({ top: 100, bottom: 126, left: 500, right: 526 }, size, { width: 1000, height: 250 });
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(p.top + size.height).toBeLessThanOrEqual(250 - 8 + 0.5);
  });
});

describe('반응 선택기', () => {
  it('스크롤 목록 밖(body)에 고정 위치로 띄우고, 위가 모자라면 버튼 아래에 둔다', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { top: 30, bottom: 52, left: 600, right: 626, width: 26, height: 22, x: 600, y: 30, toJSON() {} } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(262);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(178);
    const { container } = render(<MemoryRouter><div className="chat-list" style={{ overflow: 'auto' }}>
      <Reactions m={m} me={ME} users={users} onToggle={() => {}} />
    </div></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '반응 더하기' }));
    const pop = screen.getByRole('dialog', { name: '이모지' });
    expect(container.contains(pop)).toBe(false);
    expect(pop.parentElement).toBe(document.body);
    expect(pop.classList.contains('v055-emoji-pop-floating')).toBe(true);
    expect(pop.style.top).toBe('58px');
    expect(pop.style.left).toBe(`${626 - 262}px`);
    expect(pop.style.visibility).toBe('');
  });
  it('고르면 반응을 보내고 닫는다, 바깥을 누르면 닫는다', () => {
    const onToggle = vi.fn();
    render(<MemoryRouter><Reactions m={m} me={ME} users={users} onToggle={onToggle} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '반응 더하기' }));
    fireEvent.click(screen.getByRole('button', { name: '🎉' }));
    expect(onToggle).toHaveBeenCalledWith('🎉');
    expect(screen.queryByRole('dialog', { name: '이모지' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '반응 더하기' }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: '이모지' })).toBeNull();
  });
});
