// 메신저 영상·소리 재생: 누를 때만 받고, 못 트는 형식은 내려받기 칩
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ image: vi.fn() }));
vi.mock('../components/ui', () => ({ useToast: () => vi.fn() }));
vi.mock('./transport', async (orig) => { const o = await orig<typeof import('./transport')>(); return { ...o, chat: { ...o.chat, image: h.image } }; });
import { Attachments } from './MessageParts';
import { mediaOf } from './MediaFile';
import type { FileMeta } from './protocol';

const file = (name: string, content_type: string, o: Partial<FileMeta> = {}) => ({ id: name, name, content_type, size: 10, sha256: 'x', width: null, height: null, status: 'ready', ...o }) as FileMeta;
const blobs: Blob[] = [];

beforeEach(() => {
  h.image.mockReset().mockResolvedValue(new Uint8Array([1]));
  blobs.length = 0;
  URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return `blob:${blobs.length}`; }) as never;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((t) => (t === 'audio/flac' ? '' : 'maybe'));
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('영상·소리 첨부', () => {
  it('확장자와 서버 형식이 모두 맞는 것만 재생 대상이다', () => {
    expect(mediaOf(file('a.MP4', 'video/mp4'))).toEqual({ kind: 'video', type: 'video/mp4' });
    expect(mediaOf(file('a.webm', 'application/octet-stream'))?.kind).toBe('video');
    expect(mediaOf(file('a.mov', 'video/quicktime'))?.type).toBe('video/mp4');
    expect(mediaOf(file('a.mp4', 'text/html'))).toBeNull();
    expect(mediaOf(file('a.zip', 'application/octet-stream'))).toBeNull();
    expect(mediaOf(file('a.mp4', 'video/mp4', { status: 'blocked' as never }))).toBeNull();
  });

  it('누르기 전에는 받지 않고, 누르면 받아서 튼다. 사라지면 Blob을 놓는다', async () => {
    const { container, unmount } = render(<Attachments files={[file('회피 버그.mp4', 'video/mp4')]} />);
    expect(h.image).not.toHaveBeenCalled();
    expect(container.querySelector('video')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '회피 버그.mp4 재생' }));
    await waitFor(() => expect(container.querySelector('video')?.getAttribute('src')).toBe('blob:1'));
    expect(blobs[0].type).toBe('video/mp4');
    expect(container.querySelector('video')?.controls).toBe(true);
    expect(screen.getByRole('button', { name: '회피 버그.mp4 내려받기' })).toBeTruthy();
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
  });

  it('풀 수 없는 형식은 내려받기 칩만, 틀다가 실패하면 칩으로 돌아온다', async () => {
    const { container } = render(<Attachments files={[file('a.flac', 'application/octet-stream'), file('b.mov', 'video/quicktime')]} />);
    expect(screen.queryByRole('button', { name: 'a.flac 재생' })).toBeNull();
    expect(screen.getByRole('button', { name: 'a.flac 내려받기' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'b.mov 재생' }));
    await waitFor(() => expect(container.querySelector('video')).toBeTruthy());
    fireEvent.error(container.querySelector('video')!);
    expect(container.querySelector('video')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('재생할 수 없는');
    expect(screen.queryByRole('button', { name: 'b.mov 재생' })).toBeNull();
    expect(screen.getByRole('button', { name: 'b.mov 내려받기' })).toBeTruthy();
  });

  it('받지 못하면 다시 누를 수 있고, 다른 것을 틀면 앞의 것은 멈춘다', async () => {
    h.image.mockRejectedValueOnce({ kind: 'network', message: '끊김' });
    const { container } = render(<Attachments files={[file('a.mp3', 'audio/mpeg'), file('b.wav', 'audio/wav')]} />);
    fireEvent.click(screen.getByRole('button', { name: 'a.mp3 재생' }));
    expect((await screen.findByRole('alert')).textContent).toContain('끊김');
    fireEvent.click(screen.getByRole('button', { name: 'a.mp3 재생' }));
    await waitFor(() => expect(container.querySelectorAll('audio')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'b.wav 재생' }));
    await waitFor(() => expect(container.querySelectorAll('audio')).toHaveLength(2));
    const [a, b] = container.querySelectorAll('audio');
    fireEvent.play(a);
    fireEvent.play(b);
    expect((HTMLMediaElement.prototype.pause as ReturnType<typeof vi.fn>).mock.contexts).toEqual([a]);
  });
});
