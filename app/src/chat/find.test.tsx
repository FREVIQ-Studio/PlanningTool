// 채널 안 검색·DM 포함 검색·멘션함
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../components/ui', () => ({ useToast: () => vi.fn(), useAsk: () => vi.fn() }));
import type { ChatController } from './controller';
import { MentionsView } from './MentionsView';
import { SearchView } from './SearchView';
import { ChannelPanel } from './ChannelPanel';
import { applyEvent } from './store';
import { BOB, channel, CHANNELS, makeController, message, TS } from './testkit';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname}{decodeURIComponent(l.search)}</output>; };
function View({ ctl, of: V }: { ctl: ChatController; of: typeof SearchView | typeof MentionsView }) {
  const data = useSyncExternalStore(ctl.store.subscribe, ctl.store.get);
  return <><V ctl={ctl} data={data} /><Where /></>;
}
const hit = (id: number, channel_id: number, body: string) => ({ message: message(id, { channel_id, body }), channel_name: null, channel_kind: 'public' });
const queries = (c: ReturnType<typeof makeController>, route: string) => c.request.mock.calls.filter((x) => x[0] === route).map((x) => x[1].query);

describe('검색 범위', () => {
  const show = (c: ReturnType<typeof makeController>, url: string) => render(<MemoryRouter initialEntries={[url]}><View ctl={c.ctl} of={SearchView} /></MemoryRouter>);

  it('채널 안에서 찾고 한 번에 전체로 넓힌다. 앞 범위의 결과는 지운다', async () => {
    const c = makeController((_r, o) => ({ hits: o.query!.channel_id ? [hit(1, 3, '대시 판정')] : [hit(2, 1, '대시 이펙트')], next_cursor: null }));
    show(c, '/chat/search?in=3');
    expect(screen.getByText('#전투-기획 안의 메시지를 찾습니다.')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '대시' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(await screen.findByText('대시 판정')).toBeTruthy();
    expect(queries(c, 'search')[0]).toMatchObject({ q: '대시', channel_id: 3, include_dm: false });
    fireEvent.click(screen.getByRole('button', { name: '전체에서 찾기' }));
    expect(screen.queryByText('대시 판정')).toBeNull();
    expect(await screen.findByText('대시 이펙트')).toBeTruthy();
    expect(queries(c, 'search')[1]).toMatchObject({ q: '대시', channel_id: undefined, include_dm: false });
    expect(screen.getByTestId('where').textContent).toBe('/chat/search?q=대시');
  });

  it('DM 안에서 찾으면 DM을 넣고, 전체 검색은 고른 때만 넣는다', async () => {
    const c = makeController(() => ({ hits: [], next_cursor: null }));
    show(c, '/chat/search?q=대시&in=2');
    await waitFor(() => expect(queries(c, 'search')).toMatchObject([{ channel_id: 2, include_dm: true }]));
    cleanup();
    c.request.mockClear();
    show(c, '/chat/search?q=대시');
    await waitFor(() => expect(queries(c, 'search')).toMatchObject([{ include_dm: false }]));
    fireEvent.click(screen.getByRole('checkbox', { name: 'DM 포함' }));
    await waitFor(() => expect(queries(c, 'search')).toHaveLength(2));
    expect(queries(c, 'search')[1]).toMatchObject({ include_dm: true });
  });

  it('범위를 바꾼 뒤 늦게 온 앞 결과는 보이지 않는다', async () => {
    let late!: (v: unknown) => void;
    const c = makeController((_r, o) => (o.query!.channel_id ? new Promise((res) => { late = res; }) : { hits: [hit(2, 1, '전체 결과')], next_cursor: null }));
    show(c, '/chat/search?q=대시&in=3');
    await waitFor(() => expect(late).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '전체에서 찾기' }));
    expect(await screen.findByText('전체 결과')).toBeTruthy();
    await act(async () => { late({ hits: [hit(1, 3, '늦은 결과')], next_cursor: '1' }); });
    expect(screen.queryByText('늦은 결과')).toBeNull();
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
  });
});

describe('멘션함', () => {
  const item = (message_id: number, kind: string, o: Record<string, unknown> = {}) => ({
    kind, channel_id: 1, channel_kind: 'public', channel_name: '일반', message_id, thread_root_id: null, author_id: BOB, author_name: '밥', author_is_ai: false, preview: `부름 ${message_id}`, created_at: TS, ...o,
  });
  const show = (c: ReturnType<typeof makeController>) => render(<MemoryRouter><View ctl={c.ctl} of={MentionsView} /></MemoryRouter>);

  it('기본은 멘션만, 고르면 스레드 답글과 DM도', async () => {
    const c = makeController((_r, o) => ({ items: [...(o.query!.include_dm ? [item(9, 'dm', { channel_id: 2 })] : []), item(8, 'thread_reply', { thread_root_id: 4 }), item(7, 'mention')], next_cursor: null }));
    show(c);
    expect(await screen.findByText('부름 7')).toBeTruthy();
    expect(screen.queryByText('부름 8')).toBeNull();
    expect(queries(c, 'inbox')[0]).toMatchObject({ include_dm: false, include_ai: true });
    fireEvent.click(screen.getByRole('checkbox', { name: '스레드 답글' }));
    expect((await screen.findByText('부름 8')).closest('a')?.getAttribute('href')).toBe('/chat/c/1?m=4&t=4');
    fireEvent.click(screen.getByRole('checkbox', { name: 'DM' }));
    expect(await screen.findByText('부름 9')).toBeTruthy();
  });

  it('고른 종류가 없는 쪽은 이어 읽고, 보는 동안 온 멘션은 위에 더한다', async () => {
    const c = makeController((_r, o) => (o.query!.cursor ? { items: [item(3, 'mention')], next_cursor: null } : { items: [item(5, 'thread_reply')], next_cursor: '5' }));
    show(c);
    expect(await screen.findByText('부름 3')).toBeTruthy();
    expect(queries(c, 'inbox')).toHaveLength(2);
    act(() => c.ctl.store.update((d) => applyEvent(d, { id: 3, t: 'notification', ch: 1, ts: TS, d: { item: item(10, 'mention') } } as never)));
    expect(screen.getAllByText(/^부름/).map((x) => x.textContent)).toEqual(['부름 10', '부름 3']);
  });

  it('채널 패널에 안 읽은 채널 멘션 수를 보인다(DM·끈 채널 제외)', () => {
    const me = (o: object) => ({ ...(CHANNELS[0] as any).me, ...o });
    const { ctl } = makeController(() => ({}), [channel(1, { me: me({ mention_count: 2, unread_count: 2 }) }), channel(5, { me: me({ mention_count: 4, muted: true }) }), channel(2, { kind: 'dm', dm_user_ids: [BOB], me: me({ unread_count: 7, mention_count: 7 }) })]);
    render(<MemoryRouter><ChannelPanel ctl={ctl} data={ctl.store.get()} canCreate={false} /></MemoryRouter>);
    expect(screen.getByLabelText('안 읽은 멘션 2개').closest('a')?.getAttribute('href')).toBe('/chat/mentions');
  });
});
