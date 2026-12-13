import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { decodeBook } from '../scenario/model';
import type { DocTemplate } from '../lib/types';

const h = vi.hoisted(() => ({
  templates: { data: undefined as DocTemplate[] | undefined, isLoading: false, error: null as unknown },
  rpc: vi.fn(),
  nav: vi.fn(),
  canvas: true,
}));

vi.mock('../lib/queries/v3', () => ({ useDocTemplates: () => h.templates, useDisciplineSettings: () => ({ data: undefined }) }));
vi.mock('../lib/api', () => ({ rpc: (...a: unknown[]) => h.rpc(...a) }));
vi.mock('../lib/queries', () => ({ useRefresh: () => () => Promise.resolve() }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ canEdit: true, meta: { features: { canvas: h.canvas } } }) }));
vi.mock('react-router', () => ({ useNavigate: () => h.nav }));
vi.mock('../components/ui', () => ({ useRun: () => async (fn: () => Promise<unknown>) => fn() }));

import { CreateDocumentModal, kindOptions } from '../components/CreateDocumentModal';
import { BLANK_CHOICE, bundledChoices, outlineOf, serverChoices } from './templates';
import { applyDisciplineSettings, disciplineChoices } from './disciplines';
import { DISCIPLINE, PROFILE_DISCIPLINE } from '../lib/format';

if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
}

afterEach(() => { cleanup(); h.rpc.mockReset(); h.nav.mockReset(); h.templates.data = undefined; });

const row = (over: Partial<DocTemplate>): DocTemplate => ({
  id: 1, name: '퀘스트', icon: 'map', description: '퀘스트 흐름', kind: 'markdown', body: '## 목표\n\n## 보상\n',
  default_discipline: null, sort_order: 10, hidden: false, builtin_key: null, ...over,
});

describe('템플릿 변환', () => {
  it('목차는 #~### 제목만, 코드 블록은 건너뛴다', () => {
    expect(outlineOf('# 큰\n본문\n## 중간\n```\n## 코드 안\n```\n### 작은 ##\n#### 너무 깊음\n')).toEqual([
      { level: 1, text: '큰' }, { level: 2, text: '중간' }, { level: 3, text: '작은' },
    ]);
  });

  it('서버 템플릿: 숨김은 빼고, 캔버스 빈 본문은 앱 캔버스(같은 이름표)로 만든다', () => {
    const empty = { id: 'canvas-empty', label: '빈 캔버스', kind: 'canvas' as const, initialContent: () => 'EMPTY' };
    const wire = { id: 'canvas-wireframe', label: 'UI', kind: 'canvas' as const, initialTitle: 'UI 와이어프레임', initialContent: () => 'WIRE' };
    const out = serverChoices([
      row({ id: 1 }),
      row({ id: 2, name: '숨김', hidden: true }),
      row({ id: 3, name: '와이어', kind: 'canvas', body: '', builtin_key: 'canvas-wireframe' }),
      row({ id: 4, name: '새 캔버스', kind: 'canvas', body: '' }),
    ], [empty, wire]);
    expect(out.map((c) => c.id)).toEqual(['tpl:1', 'tpl:3', 'tpl:4']);
    expect(out[0].initialContent()).toBe('## 목표\n\n## 보상\n');
    expect(out[1].initialContent()).toBe('WIRE');
    expect(out[1].initialTitle).toBe('UI 와이어프레임');
    expect(out[2].initialContent()).toBe('EMPTY');
    expect(serverChoices([row({ kind: 'canvas', body: '' })], [])).toEqual([]);
  });

  it('서버 표가 없으면 앱 기본 템플릿을 아이콘·설명과 함께 쓴다', () => {
    const out = bundledChoices([{ id: 'asset-3d', label: '3D 리소스 발주', kind: 'markdown', initialContent: () => '## 사양\n' }]);
    expect(out[0]).toMatchObject({ icon: 'box', defaultDiscipline: 'art3d', body: '## 사양\n' });
    expect(out[0].description).not.toBe('');
  });
});

describe('직군 표시 설정', () => {
  it('이름·순서를 바꾸고 숨긴 직군은 새로 고를 때 뺀다', () => {
    const before = { ...DISCIPLINE };
    applyDisciplineSettings([
      { code: 'common', label: '공용', sort_order: 1, hidden: false },
      { code: 'dev', label: '프로그래밍', sort_order: 2, hidden: false },
      { code: 'art3d', label: '3D 아트', sort_order: 3, hidden: true },
      { code: 'planning', label: '기획팀', sort_order: 0, hidden: false },
    ]);
    expect(Object.entries(DISCIPLINE)).toEqual([['planning', '기획팀'], ['common', '공용'], ['dev', '프로그래밍'], ['art3d', '3D 아트']]);
    expect(PROFILE_DISCIPLINE.planning).toBe('기획팀');
    expect(disciplineChoices().map(([k]) => k)).toEqual(['planning', 'common', 'dev']);
    expect(disciplineChoices('art3d').map(([k]) => k)).toEqual(['planning', 'common', 'dev', 'art3d']);
    applyDisciplineSettings(Object.entries(before).map(([code, label], i) => ({ code: code as 'dev', label, sort_order: i, hidden: false })));
  });
});

describe('새 기획서 창', () => {
  it('카드·구역·목차 미리보기를 보여 주고, 제목이 없으면 만들기를 막는다', () => {
    h.templates.data = [row({ id: 1 }), row({ id: 7, name: '캔버스 틀', icon: 'frame', kind: 'canvas', body: '{"x":1}' })];
    render(<CreateDocumentModal parent={null} onClose={() => {}} />);
    expect(screen.getByRole('region', { name: '문서 템플릿' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '캔버스 템플릿' })).toBeTruthy();
    const blank = screen.getByRole('button', { name: /빈 기획서/ });
    expect(blank.getAttribute('aria-pressed')).toBe('true');
    const create = screen.getByRole('button', { name: '만들기' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('제목을 입력');
    fireEvent.click(screen.getByRole('button', { name: /^퀘스트/ }));
    expect(screen.getByRole('button', { name: /^퀘스트/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('목표')).toBeTruthy();
    expect(screen.getByText('보상')).toBeTruthy();
  });

  it('시나리오는 제목과 무관하게 첫 회차를 저장하고 생성된 문서의 편집 경로로 이동한다', async () => {
    h.templates.data = [];
    h.rpc.mockResolvedValue(73);
    render(<CreateDocumentModal parent={null} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /^시나리오/ }));
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '빈 항구' } });
    fireEvent.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(h.nav).toHaveBeenCalledWith('/docs/73/edit'));
    const [name, args] = h.rpc.mock.calls[0];
    expect(name).toBe('create_document');
    expect(args.p_title).toBe('빈 항구');
    expect(decodeBook(args.p_content)?.chapters[0].scenes[0].body).toBe('');
  });

  it('템플릿 본문·기본 직군으로 만든다 (기존 create_document RPC 그대로)', async () => {
    h.templates.data = [row({ id: 1, default_discipline: 'dev' })];
    h.rpc.mockResolvedValue(42);
    render(<CreateDocumentModal parent={null} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /^퀘스트/ }));
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '메인 퀘스트' } });
    expect((screen.getByLabelText('직군') as HTMLSelectElement).value).toBe('dev');
    fireEvent.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(h.nav).toHaveBeenCalledWith('/docs/42/edit'));
    expect(h.rpc).toHaveBeenCalledWith('create_document', { p_parent_id: null, p_discipline: 'dev', p_title: '메인 퀘스트', p_content: '## 목표\n\n## 보상\n' });
  });

  it('서버 표가 없으면(이전 DB) 앱 기본 템플릿 5종으로 동작한다', () => {
    h.templates.data = undefined;
    h.canvas = false;
    render(<CreateDocumentModal parent={null} onClose={() => {}} />);
    const names = screen.getAllByRole('button', { pressed: false }).map((b) => b.textContent ?? '');
    for (const n of ['시스템 기능', 'UI 화면', '몬스터/괴이 시트', '3D 리소스 발주', '밸런스 수치']) expect(names.some((x) => x.startsWith(n))).toBe(true);
    expect(screen.queryByRole('region', { name: '캔버스 템플릿' })).toBeNull();
    expect(BLANK_CHOICE.kind).toBe('markdown');
    expect(kindOptions).toEqual([]);
    h.canvas = true;
  });
});
