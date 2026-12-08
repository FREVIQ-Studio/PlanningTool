import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MentionInput, MentionText, decodeMentions, encodeMentions, mentionQuery } from './Mention';

afterEach(cleanup);

const A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const C = '2f8fad5b-d9cb-469f-a165-70867728950e';
const members = [{ id: A, display_name: '김민' }, { id: B, display_name: '김민성' }, { id: C, display_name: 'Alex Kim' }];

describe('멘션 변환', () => {
  it('@이름을 저장 형식으로 바꾸고 긴 이름을 먼저 맞춘다', () => {
    expect(encodeMentions('@김민성 확인 부탁', members)).toBe(`@[김민성](${B}) 확인 부탁`);
    expect(encodeMentions('@김민 확인', members)).toBe(`@[김민](${A}) 확인`);
    expect(encodeMentions('@Alex Kim, 봐 주세요', members)).toBe(`@[Alex Kim](${C}), 봐 주세요`);
  });
  it('호칭·조사가 붙어도 멘션, 이메일·모르는 이름은 그대로', () => {
    expect(encodeMentions('@김민성님 확인', members)).toBe(`@[김민성](${B})님 확인`);
    expect(encodeMentions('mail a@김민성', members)).toBe('mail a@김민성');
    expect(encodeMentions('@홍길동 누구?', members)).toBe('@홍길동 누구?');
    expect(encodeMentions('@김민수', members)).toBe('@김민수');
  });
  it('자동완성으로 고른 사람이 우선이고, 저장 형식은 다시 바꾸지 않는다', () => {
    expect(encodeMentions('@김민성 ', members, { 김민성: A })).toBe(`@[김민성](${A}) `);
    const encoded = `@[김민성](${B}) 안녕`;
    expect(encodeMentions(encoded, members)).toBe(encoded);
    expect(decodeMentions(encoded)).toEqual({ text: '@김민성 안녕', picked: { 김민성: B } });
  });
  it('커서 앞 @검색어를 찾는다', () => {
    expect(mentionQuery('안녕 @김', 5)).toEqual({ start: 3, query: '김' });
    expect(mentionQuery('a@b', 3)).toBeNull();
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
  });
  it('표시할 때 멘션을 강조한다', () => {
    render(<p><MentionText body={`@[김민성](${B}) 확인`} /></p>);
    expect(screen.getByText('@김민성').className).toContain('v3-mention');
  });
});

function Harness({ onSubmit }: { onSubmit: (body: string) => void }) {
  const [v, setV] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  return <MentionInput label="댓글" value={v} onChange={setV} members={members} picked={picked} onPick={setPicked}
    onSubmit={() => onSubmit(encodeMentions(v, members, picked))} />;
}

describe('멘션 입력', () => {
  it('@를 입력하면 목록이 뜨고 Enter로 고른 뒤 Ctrl+Enter로 보낸다', () => {
    const submit = vi.fn();
    render(<Harness onSubmit={submit} />);
    const box = screen.getByRole('combobox', { name: '댓글' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '확인 @김민', selectionStart: 6 } });
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent?.trim())).toEqual(['김 김민', '김 김민성']);
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('확인 @김민성 ');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(submit).toHaveBeenCalledWith(`확인 @[김민성](${B}) `);
  });

  it('한글 조합 중 Enter는 가로채지 않는다(IME)', () => {
    render(<Harness onSubmit={vi.fn()} />);
    const box = screen.getByRole('combobox', { name: '댓글' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '@김', selectionStart: 2 } });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(box.value).toBe('@김');
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
