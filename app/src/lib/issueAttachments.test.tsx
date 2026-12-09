// v0.4.0 #4 이슈 스크린샷
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ upload: vi.fn(), rpc: vi.fn(), select: vi.fn() }));
vi.mock('./supabase', () => ({ supabase: { storage: { from: () => ({ upload: h.upload }) } } }));
vi.mock('./api', () => ({ rpc: h.rpc, select: h.select }));
vi.mock('./image', () => ({ prepareUpload: async (f: File) => ({ blob: f, ext: 'webp', mime: 'image/webp' }) }));
import { appendImagesToNewIssue, attachmentIds, imageFiles, stripImageRefs, uploadIssueImage, useIssueImageDrop } from './issueAttachments';

afterEach(() => vi.resetAllMocks());
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const png = (name = 'image.png') => new File(['x'], name, { type: 'image/png' });

describe('이슈 스크린샷', () => {
  it('이미지 파일만 최대 5개 고른다', () => {
    const files = [png(), new File(['x'], 'a.txt', { type: 'text/plain' }), ...Array.from({ length: 6 }, () => png())];
    expect(imageFiles(files as unknown as FileList)).toHaveLength(5);
  });
  it('att 참조를 찾고 댓글 글자에서 이미지 마크다운을 뺀다', () => {
    const body = `여기 보세요 ![스샷](att:${ID}) 그리고 끝`;
    expect(attachmentIds(body)).toEqual([ID]);
    expect(stripImageRefs(body)).toBe('여기 보세요  그리고 끝');
  });
  it('issues/<id>/<uuid>.webp에 올리고 등록한 id로 마크다운을 만든다', async () => {
    h.upload.mockResolvedValue({ error: null });
    h.rpc.mockResolvedValue(ID);
    const md = await uploadIssueImage(7, png());
    expect(h.upload.mock.calls[0][0]).toMatch(/^issues\/7\/[0-9a-f-]{36}\.webp$/);
    expect(h.rpc).toHaveBeenCalledWith('register_issue_attachment', expect.objectContaining({ p_issue_id: 7, p_original_name: '스크린샷.webp' }));
    expect(md).toBe(`![스크린샷.webp](att:${ID})`);
  });
  it('이미지가 아니면 올리지 않는다', async () => {
    await expect(uploadIssueImage(7, new File(['x'], 'a.pdf', { type: 'application/pdf' }))).rejects.toThrow(/이미지/);
    expect(h.upload).not.toHaveBeenCalled();
  });
  it('새 이슈는 만든 뒤 올리고 현재 버전으로 설명 끝에 붙인다', async () => {
    h.upload.mockResolvedValue({ error: null });
    h.rpc.mockResolvedValueOnce(ID).mockResolvedValueOnce(undefined);
    h.select.mockResolvedValue({ version: 1, description: '재현 방법' });
    expect(await appendImagesToNewIssue(9, [png('bug.png')], '재현 방법')).toBe(1);
    expect(h.rpc).toHaveBeenLastCalledWith('update_issue', { p_id: 9, p_expected_version: 1, p_patch: { description: `재현 방법\n\n![bug.png](att:${ID})` }, p_reason: null });
  });
  it('붙여넣기: 이슈가 없으면 파일을 넘기고 기본 붙여넣기를 막는다', async () => {
    const onFiles = vi.fn();
    const { result } = renderHook(() => useIssueImageDrop({ issueId: null, onFiles, onError: vi.fn() }));
    const preventDefault = vi.fn();
    const file = png();
    await act(async () => { result.current.bind.onPaste({ preventDefault, clipboardData: { items: [{ kind: 'file', getAsFile: () => file }] } } as never); });
    expect(preventDefault).toHaveBeenCalled();
    expect(onFiles).toHaveBeenCalledWith([file]);
  });
});
