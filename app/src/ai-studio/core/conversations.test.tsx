import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { clearChats, newChat, send, share, stop, locationDoc, undo } from './chat';
import { lookup, patch, useChatEditor } from './documents';
import { validated, newBook, decodeBook } from '../../scenario/model';
const { invoke, rpc, select } = vi.hoisted(() => ({ invoke: vi.fn(), rpc: vi.fn(), select: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {}, isTauri: () => true }));
vi.mock('../../lib/project', () => ({ projectUrl: 'https://team.invalid' }));
vi.mock('../../lib/api', () => ({ rpc, select }));
let content = '등대는 파랗다.',
  rev = 1,
  role = 'editor',
  held = true;
const edit = JSON.stringify({ action: 'edit', id: 1, before: '파랗다', after: '노랗다' });
const ask = () => send(newChat('id', 'claude'), '파랗다를 노랗다로 바꿔 줘', 1, false, true);
beforeEach(() => {
  content = '등대는 파랗다.';
  rev = 1;
  role = 'editor';
  held = true;
  share('id', 'claude', true);
  locationDoc(1);
  rpc.mockImplementation(async (name, args) => {
    if (name === 'get_my_profile') return [{ id: 'id', status: 'active', role }];
    if (name === 'acquire_edit_lease') return { acquired: held, token: 'fixture' };
    if (name === 'renew_edit_lease') return { status: held ? 'ok' : 'lost' };
    if (name === 'save_document') {
      content = args.p_content;
      return { rev_no: ++rev };
    }
  });
  select.mockImplementation(async () => ({
    id: 1,
    title: '등대',
    kind: 'markdown',
    head_rev_no: rev,
    head_rev_id: rev,
    rev_no: rev,
    document_id: 1,
    content,
  }));
  invoke.mockResolvedValue(edit);
});
afterEach(() => {
  clearChats();
  cleanup();
  vi.resetAllMocks();
  localStorage.clear();
});
it('saves a unique span, guards undo and supports consecutive edits', async () => {
  const t = newChat('id', 'claude');
  await send(t, '문장을 바꿔 줘', 1, false, true);
  expect(content).toBe('등대는 노랗다.');
  await undo(t, t.messages[1]);
  expect(content).toBe('등대는 파랗다.');
  await send(t, '문장을 바꿔 줘', 1, false, true);
  rev++;
  content += ' 타인의 변경';
  await undo(t, t.messages[3]);
  expect(content).toContain('타인의 변경');
  expect(t.error).toContain('이후');
});
it('undo targets the changed occurrence even when replacement text already existed', async () => {
  content = '노랗다. 등대는 파랗다.';
  const t = newChat('id', 'claude');
  await send(t, '문장을 바꿔 줘', 1, false, true);
  expect(content).toBe('노랗다. 등대는 노랗다.');
  await undo(t, t.messages[1]);
  expect(content).toBe('노랗다. 등대는 파랗다.');
});
it('preserves unsaved editor text when saving', async () => {
  const saved = vi.fn();
  function Editor() {
    useChatEditor({
      id: 1,
      verify: async () => true,
      snapshot: () => ({ id: 1, title: '제목', content: '미저장 ' + content, base: 1 }),
      saved,
    });
    return null;
  }
  render(<Editor />);
  await ask();
  expect(content).toBe('미저장 등대는 노랗다.');
  expect(saved).toHaveBeenCalled();
});
it('preserves manuscript metadata and markdown structure', () => {
  const book = newBook();
  book.chapters[0].memo = '메모';
  book.chapters[0].scenes[0].body = '파랗다';
  const change = JSON.parse(edit);
  const result = decodeBook(patch(validated(book), change).content);
  book.chapters[0].scenes[0].body = '노랗다';
  expect(result).toEqual(book);
  const md = '> [!NOTE]\n> 파랗다\n<details>\nDOC-7 ![첨부](att:x)\n</details>';
  expect(patch(md, change).content).toBe(md.replace('파랗다', '노랗다'));
  expect(() => patch(md, { ...change, before: 'DOC-7' })).toThrow();
});
it('blocks hidden instructions, viewer writes, lost leases and concurrent saves', async () => {
  await expect(send(newChat('id', 'claude'), '요약해 줘', 1, false, true)).rejects.toThrow();
  role = 'viewer';
  await expect(ask()).rejects.toThrow();
  role = 'editor';
  held = false;
  await expect(ask()).rejects.toThrow(/잠금/);
  held = true;
  invoke.mockImplementationOnce(async () => {
    rev++;
    return edit;
  });
  await expect(ask()).rejects.toThrow(/바뀌/);
  expect(content).toBe('등대는 파랗다.');
});
it('asks before changing another document and refuses hidden edits after navigation', async () => {
  const t = newChat('id', 'claude');
  invoke.mockResolvedValueOnce(JSON.stringify({ action: 'read', id: 1 }));
  locationDoc(2);
  const job = send(t, '문장을 고쳐 줘', undefined, false, true);
  await waitFor(() => expect(t.pending?.doc).toContain('등대'));
  t.pending!.decide(false);
  await expect(job).rejects.toThrow();
  expect(rev).toBe(1);
});
it('continues past 30k and refuses inaccessible revisions', async () => {
  content = '긴'.repeat(40000) + '마지막';
  const read = (offset: number) => lookup({ action: 'read', id: 1, offset }, new Map(), vi.fn(), vi.fn());
  expect(await read(36000)).toMatchObject({ content: expect.stringContaining('마지막'), next: null });
  select.mockRejectedValueOnce(Error('rls'));
  await expect(read(0)).rejects.toThrow(/권한/);
});
it('does not time out long chats or cancel another conversation', async () => {
  const a = newChat('id', 'claude'),
    b = newChat('id', 'claude');
  let done!: (s: string) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<string>((r) => {
        done = r;
      }),
  );
  const first = send(a, '안녕');
  await waitFor(() => expect(invoke).toHaveBeenCalled());
  vi.useFakeTimers();
  try {
    await vi.advanceTimersByTimeAsync(300000);
    expect(a.job).toBeTruthy();
    invoke.mockResolvedValueOnce('네');
    expect(await send(b, '두 번째')).toBe('네');
    stop(a);
    done('이전 답');
    await expect(first).rejects.toThrow(/중지/);
    expect(b.messages.at(-1)?.text).toBe('네');
  } finally {
    vi.useRealTimers();
  }
});
it('revokes access and clears pending jobs', async () => {
  const t = newChat('id', 'claude');
  share('id', 'claude', false);
  expect(t.job).toBeUndefined();
  expect(localStorage.getItem('folio.chat.share.1.id.claude')).toBe('no');
}, 500);
