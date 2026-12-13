import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { clearChats, newChat, send, share, stop, locationDoc, undo } from './chat';
import { applyBatch } from './edits';
import { lookup, useChatEditor } from './documents';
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
  expect(content).toBe('등대는 파랗다. 타인의 변경');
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
  const result = decodeBook(
    applyBatch(
      { content: validated(book), title: '제목' },
      { id: 1, ops: [{ ...change, op: 'replace', chapter: 1, scene: 1 }] },
    ).content,
  );
  book.chapters[0].scenes[0].body = '노랗다';
  expect(result).toEqual(book);
  const md = '> [!NOTE]\n> 파랗다\n<details>\nDOC-7 ![첨부](att:x)\n</details>';
  expect(applyBatch({ title: '제목', content: md }, change).content).toBe(md.replace('파랗다', '노랗다'));
});
it('blocks hidden instructions, viewer writes, lost leases and concurrent saves', async () => {
  const t = newChat('id', 'claude');
  t.readOnly = true;
  await expect(send(t, '요약해 줘', 1, false, true)).rejects.toThrow();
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

it('requires one approval in this conversation and continues the original request', async () => {
  const t = newChat('id', 'claude');
  locationDoc(2);
  invoke.mockResolvedValueOnce(JSON.stringify({ action: 'read', id: 1 }));
  const job = send(t, '더 짧게', undefined, false, true);
  await waitFor(() => expect(t.pending?.doc).toContain('등대'));
  t.pending!.decide(true);
  await job;
  expect(rev).toBe(2);
  invoke
    .mockResolvedValueOnce(JSON.stringify({ action: 'read', id: 1 }))
    .mockResolvedValueOnce(JSON.stringify({ action: 'edit', id: 1, ops: [{ op: 'append', after: '바다' }] }));
  await send(t, '문단 추가해 줄래?', undefined, false, true);
  expect(rev).toBe(3);
  expect(t.pending).toBeUndefined();
});
it('retries a whole failed batch and makes exactly one revision', async () => {
  const t = newChat('id', 'claude');
  invoke.mockResolvedValueOnce(
    JSON.stringify({
      action: 'edit',
      id: 1,
      ops: [
        { op: 'append', after: '버림' },
        { op: 'delete', before: '없음' },
      ],
    }),
  );
  invoke.mockResolvedValueOnce(
    JSON.stringify({
      action: 'edit',
      id: 1,
      ops: [
        { op: 'title', after: '등대 계획' },
        { op: 'append', after: '항구' },
      ],
    }),
  );
  await send(t, '정리해 줘', 1, false, true);
  expect(content).toBe('등대는 파랗다.\n\n항구');
  expect(rev).toBe(2);
  expect(t.messages[1].change?.changes).toHaveLength(2);
  expect(invoke.mock.calls[1][1].prompt).toContain('원문에 없는');
});
it('blocks reference loss after two correction attempts', async () => {
  content = '[[문서]] ![종](att:123)';
  invoke.mockResolvedValue(
    JSON.stringify({ action: 'edit', id: 1, ops: [{ op: 'delete', before: '[[문서]]' }] }),
  );
  await expect(ask()).rejects.toThrow(/링크/);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(rev).toBe(1);
});
it('reaches a late paragraph after more than twelve pages', async () => {
  content = '한'.repeat(260000) + '파랗다';
  for (let i = 1; i <= 14; i++)
    invoke.mockResolvedValueOnce(JSON.stringify({ action: 'read', id: 1, offset: 18000 * i }));
  await ask();
  expect(content.endsWith('노랗다')).toBe(true);
});
it('requires a separate deletion decision for scene removal', async () => {
  const b = newBook();
  b.chapters[0].scenes.push({ ...b.chapters[0].scenes[0], id: 'scene2' });
  content = validated(b);
  const t = newChat('id', 'claude');
  invoke.mockResolvedValue(
    JSON.stringify({ action: 'edit', id: 1, ops: [{ op: 'deleteScene', chapter: 1, scene: 2 }] }),
  );
  const request = send(t, '장면 하나 지워 줘', 1, false, true);
  await waitFor(() => expect(t.pending?.reason).toContain('장면'));
  t.pending!.decide(false);
  await expect(request).rejects.toThrow(/삭제/);
  expect(rev).toBe(1);
});
