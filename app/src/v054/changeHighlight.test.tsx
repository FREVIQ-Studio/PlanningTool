import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { DocumentRow, Revision } from '../lib/types';
import { RevisionBody } from '../components/RevisionBody';
import { ChangeHighlight } from './changeHighlight';

const state = { mine: 'stale' as 'stale' | 'checked' | 'none' };
const OLD = '# 규칙\n\n첫 문단\n\n지울 문단\n\n끝 문단\n';
const NEW = '# 규칙\n\n첫 문단 수정\n\n끝 문단\n\n새 문단\n';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ profile: { id: 'me' }, offline: false }) }));
vi.mock('../lib/api', () => ({ select: vi.fn(async () => ({ head_rev_id: 10, published_rev_id: 9, checked_at: '' })), rpc: vi.fn() }));
vi.mock('../lib/queries', () => ({
  useRevision: (id: number | null) => ({ data: id === 9 ? { id: 9, content: OLD } : id === 10 ? { id: 10, content: OLD } : undefined }),
}));
vi.mock('../v053/docChecks', () => ({
  useDocChecks: () => ({ data: new Map() }),
  docCheckInfo: () => ({ mine: state.mine, fresh: [], stale: [] }),
}));
vi.mock('@tanstack/react-query', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-query')>();
  return { ...real, useQuery: ({ enabled }: { enabled?: boolean }) => ({ data: enabled ? { head_rev_id: 10, published_rev_id: 9, checked_at: '' } : undefined }) };
});

afterEach(() => { cleanup(); state.mine = 'stale'; });

const doc = { id: 5, kind: 'markdown', deleted_at: null, publish_state: 'published', head_rev_id: 12 } as unknown as DocumentRow;
const rev = { id: 12, title: '규칙', content: NEW, version_no: 2 } as unknown as Revision;
const view = (tab: 'draft' | 'published' = 'published', r = rev) => render(<MemoryRouter>
  <ChangeHighlight doc={doc} revision={r} tab={tab}><RevisionBody title={r.title} content={r.content} /></ChangeHighlight>
</MemoryRouter>);

it('확인 이후 바뀐 곳 수를 위 막대에 보이고 블록을 칠한다', async () => {
  const { container } = view();
  expect(await screen.findByText(/곳/)).toBeTruthy();
  expect(container.querySelector('.v054-bar-title')?.textContent).toBe('확인 이후 2곳 바뀜');
  expect([...container.querySelectorAll('.v054-chg')].map((e) => e.textContent)).toEqual(['첫 문단 수정', '새 문단']);
  expect(container.querySelector('.v054-del del')?.textContent).toBe('지울 문단');
  fireEvent.click(screen.getByRole('button', { name: /강조 끄기/ }));
  expect(container.querySelector('.v054-hl')?.classList.contains('v054-off')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '다음 변경' }));
});

it('다시 확인해 최신이면(또는 확인한 적 없으면) 강조하지 않는다', () => {
  state.mine = 'checked';
  const { container } = view();
  expect(container.querySelector('.v054-bar, .v054-chg, .v054-del')).toBeNull();
  cleanup();
  state.mine = 'none';
  const r2 = view();
  expect(r2.container.querySelector('.v054-bar, .v054-chg, .v054-del')).toBeNull();
});

it('보는 리비전이 기준과 같으면 바뀌지 않았다고 알린다', () => {
  const { container } = view('draft', { ...rev, id: 10, content: OLD } as Revision);
  expect(container.querySelector('.v054-bar-quiet')?.textContent).toContain('바뀌지 않았습니다');
  expect(container.querySelector('.v054-chg')).toBeNull();
});
