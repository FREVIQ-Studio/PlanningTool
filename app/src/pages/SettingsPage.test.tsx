import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ version: '0.3.4', profile: { id: 'u1' }, canParticipate: true }) }));
vi.mock('../components/ui', () => ({ useAsk: () => async () => true, useRun: () => async (f: () => unknown) => f(), useToast: () => () => {} }));

import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { InputSettings, SettingsPage, UpdateSettings } from './SettingsPage';
import { CORE_CATEGORIES } from '../settings/categories';
import { mergeCategories, registerSettingsCategory, registerSettingsSection, type SettingsCategory } from '../settings/registry';
import { getInputPrefs, resetInputPrefs } from '../lib/inputPrefs';

afterEach(() => { cleanup(); resetInputPrefs(); });

describe('설정 → 업데이트 확인', () => {
  it('현재 버전을 보이고, 확인 중 → 최신 버전', async () => {
    let done!: (v: { kind: 'latest' }) => void;
    const check = vi.fn(() => new Promise<{ kind: 'latest' }>((r) => { done = r; }));
    render(<UpdateSettings check={check} desktop />);
    expect(screen.getByTestId('app-version').textContent).toBe('0.3.4');
    fireEvent.click(screen.getByRole('button', { name: '업데이트 확인' }));
    expect(screen.getByRole('button', { name: '확인 중…' })).toHaveProperty('disabled', true);
    await act(async () => done({ kind: 'latest' }));
    expect(screen.getByRole('status').textContent).toBe('최신 버전입니다.');
  });

  it('새 버전이 있으면 기존 설치 흐름(배너와 같은 install)으로 연결', async () => {
    const install = vi.fn(async () => {});
    render(<UpdateSettings check={async () => ({ kind: 'available', version: '0.3.5' })} install={install} desktop />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '업데이트 확인' })); });
    expect(screen.getByRole('status').textContent).toContain('새 버전 0.3.5');
    fireEvent.click(screen.getByRole('button', { name: '지금 업데이트' }));
    expect(install).toHaveBeenCalledOnce();
  });

  it('실패와 웹 실행을 알려 준다', async () => {
    render(<UpdateSettings check={async () => ({ kind: 'error', message: 'timeout' })} desktop />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '업데이트 확인' })); });
    expect(screen.getByRole('status').textContent).toContain('확인하지 못했습니다');
    cleanup();
    render(<UpdateSettings check={vi.fn()} desktop={false} />);
    expect(screen.getByRole('button', { name: '업데이트 확인' })).toHaveProperty('disabled', true);
  });
});

describe('설정 → 제스처·단축키', () => {
  it('켜기/끄기, 제스처 동작 바꾸기, 단축키 바꾸기(충돌 검사), 기본값 복원', async () => {
    render(<InputSettings />);
    fireEvent.click(screen.getByLabelText(/터치패드 두 손가락/));
    expect(getInputPrefs().swipe).toBe(false);
    fireEvent.change(screen.getByLabelText('↑ 동작'), { target: { value: 'palette' } });
    expect(getInputPrefs().gestureMap.U).toBe('palette');
    fireEvent.click(screen.getByRole('button', { name: '뒤로 단축키 바꾸기' }));
    const rec = screen.getByLabelText('새 단축키 입력');
    fireEvent.keyDown(rec, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('alert').textContent).toContain('검색');
    expect(getInputPrefs().keys.back).toEqual(['Alt+ArrowLeft']);
    fireEvent.keyDown(rec, { key: 'b', altKey: true });
    expect(getInputPrefs().keys.back).toEqual(['Alt+B']);
    expect(screen.getByText('Alt + B')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /기본값 복원/ })); });
    expect(getInputPrefs().swipe).toBe(true);
    expect(getInputPrefs().keys.back).toEqual(['Alt+ArrowLeft']);
  });
});

describe('설정창 카테고리(0.7.1)', () => {
  const Probe = (text: string) => () => <p>{text}</p>;
  const cats = (): SettingsCategory[] => [
    { id: 'account', label: '내 계정', group: 'user', order: 10, sections: [{ id: 'pw', title: '비밀번호 변경', keywords: ['암호'], Component: Probe('비번 칸') }] },
    { id: 'theme', label: '모양', group: 'app', order: 10, sections: [], placeholder: <p>테마 자리</p> },
    { id: 'input', label: '단축키·제스처', group: 'app', order: 50, sections: [{ id: 'k', title: '제스처·단축키', keywords: ['마우스'], Component: Probe('단축키 칸') }] },
    { id: 'admin', label: '관리', group: 'admin', order: 10, sections: [{ id: 'l', title: '관리 화면', Component: Probe('관리 칸') }] },
  ];
  const Where = () => { const l = useLocation(); return <span data-testid="where">{l.pathname + l.search}</span>; };
  const mount = (entries = ['/', '/settings']) => render(<MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
    <Routes><Route path="*" element={<><SettingsPage categories={cats()} /><Where /></>} /></Routes>
  </MemoryRouter>);

  it('관리자 전용 카테고리는 관리자 역할에게만 보인다', () => {
    mount();
    expect(screen.queryByRole('tab', { name: /관리/ })).toBeNull();
    expect(screen.getByRole('tab', { name: '내 계정' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('비번 칸')).toBeTruthy();
  });

  it('화살표로 카테고리를 옮기고, 빈 자리에는 안내를 보인다', () => {
    mount();
    const first = screen.getByRole('tab', { name: '내 계정' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(screen.getByRole('tab', { name: '모양' }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '모양' }));
    expect(screen.getByText('테마 자리')).toBeTruthy();
    expect(screen.getByTestId('where').textContent).toBe('/settings?c=theme');
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(screen.getByText('단축키 칸')).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('tab', { name: '내 계정' }).getAttribute('aria-selected')).toBe('true');
  });

  it('검색은 칸 이름·낱말로 찾고, Esc는 검색어를 먼저 지운다', () => {
    mount();
    const box = screen.getByLabelText('설정 검색');
    fireEvent.change(box, { target: { value: '마우스' } });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['단축키·제스처1']);
    expect(screen.getByText('단축키 칸')).toBeTruthy();
    expect(screen.queryByText('비번 칸')).toBeNull();
    fireEvent.change(box, { target: { value: '없는말' } });
    expect(screen.getByRole('status').textContent).toContain('맞는 설정이 없습니다');
    box.focus();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect((box as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('where').textContent).toBe('/settings');
  });

  it('Esc와 닫기 단추는 이전 화면으로 돌아간다. 열린 대화상자가 있으면 닫지 않는다', () => {
    mount();
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('where').textContent).toBe('/settings');
    dialog.remove();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('where').textContent).toBe('/');
  });

  it('처음 연 창이면 닫을 때 홈으로 간다', () => {
    mount(['/settings?c=input']);
    expect(screen.getByText('단축키 칸')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: '설정 닫기 (Esc)' })[0]);
    expect(screen.getByTestId('where').textContent).toBe('/');
  });
});

describe('설정 등록부', () => {
  it('등록한 칸과 카테고리를 합치고, 옛 설정 칸이 모두 기본 카테고리에 있다', () => {
    registerSettingsSection('theme', { id: 'test-theme', title: '테마 시험', Component: () => null });
    registerSettingsCategory({ id: 'test-cat', label: '시험', group: 'app', order: 99, sections: [] });
    const merged = mergeCategories(CORE_CATEGORIES, { isAdminRole: false });
    expect(merged.find((c) => c.id === 'theme')!.sections.map((s) => s.id)).toContain('test-theme');
    expect(merged.map((c) => c.id)).toEqual(['account', 'profile', 'theme', 'ai', 'notifications', 'voice', 'messenger', 'input', 'advanced', 'test-cat']);
    expect(mergeCategories(CORE_CATEGORIES, { isAdminRole: true }).at(-1)!.id).toBe('admin');
    const ids = CORE_CATEGORIES.flatMap((c) => c.sections.map((s) => `${c.id}.${s.id}`));
    for (const id of ['account.info', 'account.password', 'profile.name', 'notifications.desktop', 'messenger.notify', 'input.input', 'advanced.update', 'advanced.startup', 'advanced.offline', 'advanced.cli', 'admin.links']) expect(ids).toContain(id);
  });
});
