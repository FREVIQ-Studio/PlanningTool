import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse, RichText } from './richText';
import { Composer, wrapSelection } from './Composer';
import { MessageList, continues, type Message, type Thread } from './MessageList';
import { shortName } from './names';

vi.mock('../lib/native', () => ({ openExternal: vi.fn() }));
afterEach(cleanup);

const U1 = '0f8fad5b-d9cb-469f-a165-70867728950e';
const U2 = '1f8fad5b-d9cb-469f-a165-70867728950e';
const msg = (id: number, author: string, createdAt: string, extra: Partial<Message> = {}): Message =>
  ({ id, authorId: author, authorName: author === U1 ? '김민성' : '강주현', createdAt, body: `본문 ${id}`, ...extra });

describe('댓글 서식', () => {
  it('굵게·기울임·취소선·코드·링크·멘션을 나눈다', () => {
    expect(parse('**굵게** _기울임_ ~~지움~~ `a_b`')).toEqual([
      { t: 'bold', c: [{ t: 'text', v: '굵게' }] }, { t: 'text', v: ' ' },
      { t: 'italic', c: [{ t: 'text', v: '기울임' }] }, { t: 'text', v: ' ' },
      { t: 'strike', c: [{ t: 'text', v: '지움' }] }, { t: 'text', v: ' ' },
      { t: 'code', v: 'a_b' },
    ]);
    expect(parse(`@[김민성](${U1}) 확인`)[0]).toEqual({ t: 'mention', name: '김민성', id: U1 });
    expect(parse('[문서](https://example.com/a)')[0]).toMatchObject({ t: 'link', href: 'https://example.com/a' });
  });
  it('snake_case와 http 주소, 짝 없는 표시는 글자 그대로 둔다', () => {
    expect(parse('move_speed_max 값')).toEqual([{ t: 'text', v: 'move_speed_max 값' }]);
    expect(parse('http://x.test **열림')).toEqual([{ t: 'text', v: 'http://x.test **열림' }]);
  });
  it('한글 조사가 바로 붙어도 기울임이 닫힌다', () => {
    expect(parse('_테이블 이름_은')[0]).toEqual({ t: 'italic', c: [{ t: 'text', v: '테이블 이름' }] });
  });
  it('주소 끝 문장부호는 링크에 넣지 않고, 링크는 https만 앱 밖으로 연다', async () => {
    const { openExternal } = await import('../lib/native');
    render(<p><RichText body="참고: https://example.com/run. 끝" /></p>);
    const a = screen.getByRole('link');
    expect(a.getAttribute('href')).toBe('https://example.com/run');
    fireEvent.click(a);
    expect(openExternal).toHaveBeenCalledWith('https://example.com/run');
  });
  it('HTML은 글자로만 보인다', () => {
    const { container } = render(<p><RichText body={'<img src=x onerror=alert(1)> **b**'} /></p>);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('메시지 묶기', () => {
  const t = (min: number) => new Date(2026, 11, 10, 14, min).toISOString();
  it('같은 사람이 5분 안에 이어 쓰면 묶는다', () => {
    expect(continues(msg(1, U1, t(0)), msg(2, U1, t(4)))).toBe(true);
    expect(continues(msg(1, U1, t(0)), msg(2, U1, t(6)))).toBe(false);
    expect(continues(msg(1, U1, t(0)), msg(2, U2, t(1)))).toBe(false);
  });
  it('질문·삭제·답글 달린 메시지 뒤는 묶지 않는다', () => {
    expect(continues(msg(1, U1, t(0), { question: true }), msg(2, U1, t(1)))).toBe(false);
    expect(continues(msg(1, U1, t(0), { deleted: true }), msg(2, U1, t(1)))).toBe(false);
    const withReply: Thread = { root: msg(1, U1, t(0)), replies: [msg(3, U2, t(1))] };
    expect(continues(withReply, { root: msg(2, U1, t(2)), replies: [] })).toBe(false);
  });
  it('이름 줄은 묶음 첫 메시지에만, 답글은 "답글 N개"로 접고 편다', () => {
    const t0 = new Date(); t0.setSeconds(0, 0);
    const at = (min: number) => new Date(t0.getTime() + min * 60000).toISOString();
    const threads: Thread[] = [
      { root: msg(1, U1, at(0)), replies: [] },
      { root: msg(2, U1, at(1)), replies: [msg(3, U2, at(2))] },
    ];
    const onToggle = vi.fn();
    const { container, rerender } = render(<MessageList threads={threads} actions={() => []} openThreads={new Set()} onToggleThread={onToggle} />);
    expect(container.querySelectorAll('.v055-name')).toHaveLength(1);
    expect(screen.queryByText('본문 3')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /답글 1개/ }));
    expect(onToggle).toHaveBeenCalledWith(2);
    rerender(<MessageList threads={threads} actions={() => []} openThreads={new Set([2])} onToggleThread={onToggle} />);
    expect(screen.getByText('본문 3')).toBeTruthy();
  });
  it('동작 도구는 넘긴 동작만 보인다', () => {
    const onDelete = vi.fn();
    render(<MessageList threads={[{ root: msg(1, U1, new Date().toISOString()), replies: [] }]}
      actions={() => [{ key: 'delete', label: '삭제', icon: null, onClick: onDelete }]} />);
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    expect(onDelete).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '수정' })).toBeNull();
  });
});

describe('컴포저', () => {
  function Harness({ onSubmit, onAttach }: { onSubmit: (v: string) => void; onAttach?: (f: File[]) => void }) {
    const [v, setV] = useState('');
    const [picked, setPicked] = useState<Record<string, string>>({});
    return <Composer label="댓글 내용" value={v} onChange={setV} members={[{ id: U1, display_name: '김민성' }]} picked={picked}
      onPick={setPicked} placeholder="캐릭터 이동에 댓글 남기기" onSubmit={() => { onSubmit(v); setV(''); }} onAttach={onAttach} />;
  }
  it('대상 이름이 든 자리표시, 입력이 있을 때만 보내기', () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    const box = screen.getByRole('combobox', { name: '댓글 내용' }) as HTMLTextAreaElement;
    expect(box.placeholder).toBe('캐릭터 이동에 댓글 남기기');
    const send = screen.getByRole('button', { name: '보내기' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(box, { target: { value: '  ' } });
    expect(send.disabled).toBe(true);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: '안녕하세요' } });
    expect(send.disabled).toBe(false);
  });
  it('Enter는 보내고 Shift+Enter는 보내지 않는다', () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    const box = screen.getByRole('combobox', { name: '댓글 내용' });
    fireEvent.change(box, { target: { value: '첫 줄' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith('첫 줄');
  });
  it('한글 조합 중 Enter는 보내지 않는다', () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    const box = screen.getByRole('combobox', { name: '댓글 내용' });
    fireEvent.change(box, { target: { value: '한' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it('서식 도구를 켜고 굵게를 누르면 선택을 감싼다', () => {
    render(<Harness onSubmit={() => {}} />);
    const box = screen.getByRole('combobox', { name: '댓글 내용' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '중요 공지' } });
    box.setSelectionRange(0, 2);
    fireEvent.click(screen.getByRole('button', { name: '서식 도구' }));
    fireEvent.click(screen.getByRole('button', { name: /굵게/ }));
    expect(box.value).toBe('**중요** 공지');
  });
  it('이모지를 고르면 커서 자리에 넣는다', () => {
    render(<Harness onSubmit={() => {}} />);
    const box = screen.getByRole('combobox', { name: '댓글 내용' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '좋아요' } });
    box.setSelectionRange(3, 3);
    fireEvent.click(screen.getByRole('button', { name: '이모지' }));
    fireEvent.click(screen.getByRole('button', { name: '👍' }));
    expect(box.value).toBe('좋아요👍');
  });
  it('첨부는 지원하는 화면에서만 + 버튼이 보인다', () => {
    const { unmount } = render(<Harness onSubmit={() => {}} />);
    expect(screen.queryByRole('button', { name: '파일 첨부' })).toBeNull();
    unmount();
    render(<Harness onSubmit={() => {}} onAttach={() => {}} />);
    expect(screen.getByRole('button', { name: '파일 첨부' })).toBeTruthy();
  });
  it('wrapSelection: 선택이 없으면 표시 한 쌍 가운데에 커서', () => {
    expect(wrapSelection('ab', 1, 1, '`')).toEqual({ next: 'a``b', selStart: 2, selEnd: 2, insert: '``' });
  });
});

describe('대상 이름', () => {
  it('비면 기본값, 길면 줄인다', () => {
    expect(shortName('', '이 기획서')).toBe('이 기획서');
    expect(shortName('가'.repeat(40), 'x', 10)).toBe(`${'가'.repeat(9)}…`);
  });
});
