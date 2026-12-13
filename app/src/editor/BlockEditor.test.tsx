import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';

vi.mock('../components/MarkdownView', () => ({ loadAttachment: vi.fn(async () => null) }));

import { BlockEditor, type BlockEditorApi } from './BlockEditor';

afterEach(cleanup);

// jsdom의 Range에는 getClientRects가 없다. 이미지가 늦게 그려져 ProseMirror가 선택 위치로 스크롤할 때
// 시험이 끝난 뒤 예외가 나 다른 시험까지 실패로 보이던 것을 막는다.
const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
if (!Range.prototype.getClientRects) Range.prototype.getClientRects = emptyRects;
if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect();

function setup(initial = '# 제목\n\n본문\n') {
  const onChange = vi.fn();
  const onPickImage = vi.fn();
  const apiRef = createRef<BlockEditorApi | null>() as React.RefObject<BlockEditorApi | null>;
  const r = render(<BlockEditor initial={initial} uid="u1" onChange={onChange} onUpload={vi.fn()} onPickImage={onPickImage} apiRef={apiRef}
    linkDocs={[{ id: 12, title: '전투 [수정]' }, { id: 3, title: '전투 수치표', path: '전투' }, { id: 7, title: '경제' }]} />);
  return { ...r, onChange, onPickImage, apiRef };
}

describe('BlockEditor', () => {
  it('마크다운을 서식 그대로 보여 주고, 열기만 해서는 바뀐 것으로 치지 않는다', () => {
    const { container, onChange } = setup();
    expect(container.querySelector('h1')?.textContent).toBe('제목');
    expect(container.querySelector('p')?.textContent).toBe('본문');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('첨부 넣기는 마크다운으로 이어 붙는다', async () => {
    const { apiRef, onChange } = setup('본문\n');
    act(() => apiRef.current!.insertMarkdown('![그림](att:0f8fad5b-d9cb-469f-a165-70867728950e)'));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.lastCall![0]).toContain('![그림](att:0f8fad5b-d9cb-469f-a165-70867728950e)');
  });

  it("'/'를 치면 블록 메뉴가 뜨고, 고르면 블록이 바뀐다", async () => {
    const { apiRef, container } = setup('');
    act(() => apiRef.current!.insertMarkdown('/제목'));
    const menu = await screen.findByRole('listbox', { name: '블록 넣기' });
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['H1제목 1큰 제목', 'H2제목 2중간 제목', 'H3제목 3작은 제목']);
    fireEvent.mouseDown(options[1]);
    await waitFor(() => expect(menu.isConnected).toBe(false));
    expect(container.querySelector('h2')).not.toBeNull();
    expect(container.textContent).not.toContain('/제목');
  });

  it("'[['로 기획서를 찾아 제목 링크를 넣는다", async () => {
    const { apiRef, onChange } = setup('');
    act(() => apiRef.current!.insertMarkdown('참고 [[전투'));
    await screen.findByRole('listbox', { name: '기획서 링크 넣기' });
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['전투 [수정]DOC-12', '전투 수치표DOC-3 · 전투']);
    fireEvent.mouseDown(options[0]);
    await waitFor(() => expect(onChange.mock.lastCall![0]).toBe('참고 [전투 \\[수정\\]](DOC-12)\n'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it("'/이미지'는 파일 고르기를 연다", async () => {
    const { apiRef, onPickImage } = setup('');
    act(() => apiRef.current!.insertMarkdown('/이미지'));
    const opt = await screen.findByRole('option');
    fireEvent.mouseDown(opt);
    expect(onPickImage).toHaveBeenCalledTimes(1);
  });
});
