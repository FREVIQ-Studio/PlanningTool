// Ctrl+K에서 채널·DM으로 바로 가기
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ ctl: null as any, rpc: vi.fn(), offline: false, close: vi.fn() }));
vi.mock('../lib/api', () => ({ rpc: h.rpc }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: 'u1' }, offline: h.offline }) }));
vi.mock('../lib/queries', () => ({ useBuilds: () => ({ data: [] }), useAllItems: () => ({ data: [] }), useDocuments: () => ({ data: [{ id: 3, title: '전투 기획서', deleted_at: null }] }) }));
vi.mock('./ChatProvider', async () => {
  const { useSyncExternalStore } = await import('react');
  const { emptyData } = await import('./store');
  const none = emptyData();
  return { useChatController: () => h.ctl, useChatData: () => useSyncExternalStore(h.ctl?.store.subscribe ?? (() => () => {}), h.ctl?.store.get ?? (() => none)) };
});

import { CommandPalette } from '../components/CommandPalette';
import { KIM, channel, makeController } from './testkit';

const Where = () => <output data-testid="at">{useLocation().pathname}</output>;
const show = () => render(<MemoryRouter><CommandPalette onClose={h.close} /><Where /></MemoryRouter>);
const input = () => screen.getByPlaceholderText(/검색어/);
const type = (v: string) => fireEvent.change(input(), { target: { value: v } });
const key = (k: string) => fireEvent.keyDown(input(), { key: k });
const titles = () => [...document.querySelectorAll('.palette-row .pr-title')].map((e) => e.textContent);
const selected = () => document.querySelector('.palette-row.sel .pr-title')?.textContent;
const at = () => screen.getByTestId('at').textContent;

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); h.offline = false; h.rpc.mockResolvedValue([]); h.ctl = makeController(() => ({ channel: channel(9, { kind: 'dm', name: null }) })).ctl; });
afterEach(cleanup);

describe('Ctrl+K 채널·DM', () => {
  it('#은 채널만: 초성과 부분 일치로 찾아 Enter로 간다(서버 검색은 하지 않는다)', async () => {
    show();
    type('#ㅈㅌ');
    expect(titles()).toEqual(['전투-기획']);
    expect(screen.getByText('안 읽음 2')).toBeTruthy();
    key('Enter');
    expect(at()).toBe('/chat/c/3');
    expect(h.close).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 300));
    expect(h.rpc).not.toHaveBeenCalled();
  });
  it('@은 DM과 사람만: DM이 없는 사람은 새 DM을 열어 간다', async () => {
    show();
    type('@');
    expect(titles()).toEqual(['밥', '김철수']);
    type('@철수');
    key('Enter'); key('Enter');
    await waitFor(() => expect(at()).toBe('/chat/c/9'));
    expect(h.ctl.t.request).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.ctl.t.request.mock.calls[0])).toContain(KIM);
  });
  it('새 DM을 열지 못하면 닫지 않고 알린다', async () => {
    h.ctl = makeController(() => { throw { kind: 'network', message: '연결할 수 없습니다.' }; }).ctl;
    show();
    type('@김');
    key('Enter');
    expect((await screen.findByRole('alert')).textContent).toBe('연결할 수 없습니다.');
    expect(h.close).not.toHaveBeenCalled();
  });
  it('그냥 치면 채널이 먼저, 검색 결과가 다음이고 화살표로 이어서 고른다', async () => {
    h.rpc.mockResolvedValue([{ kind: 'document', id: 3, path: '/docs/3', title: '전투 기획서', subtitle: 'DOC-3', snippet: null, is_draft: false, deleted: false }]);
    show();
    type('전투');
    expect(titles()).toEqual(['전투-기획']);
    await waitFor(() => expect(titles()).toEqual(['전투-기획', '전투 기획서']));
    expect(selected()).toBe('전투-기획');
    key('ArrowDown');
    expect(selected()).toBe('전투 기획서');
    key('ArrowDown');
    expect(selected()).toBe('전투 기획서');
    key('Enter');
    expect(at()).toBe('/docs/3');
  });
  it('종류에서 채널·DM만 고를 수 있고, 다른 종류를 고르면 섞지 않는다', () => {
    show();
    fireEvent.change(screen.getByLabelText('종류'), { target: { value: 'chat' } });
    expect(titles()).toContain('일반');
    expect(titles()).toContain('밥');
    fireEvent.change(screen.getByLabelText('종류'), { target: { value: 'issue' } });
    type('전투');
    expect(titles()).toEqual([]);
  });
  it('메신저를 쓰지 않으면 예전과 같다', () => {
    h.ctl = null;
    show();
    expect(screen.queryByRole('option', { name: '채널·DM' })).toBeNull();
    expect(screen.queryByText(/메신저에 바로/)).toBeNull();
    type('전투');
    expect(titles()).toEqual([]);
  });
  it('오프라인에서도 받아 둔 채널로 간다', () => {
    h.offline = true;
    show();
    type('전투');
    expect(titles()).toEqual(['전투-기획', '전투 기획서']);
  });
});
