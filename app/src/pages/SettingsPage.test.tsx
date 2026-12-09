import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ version: '0.3.4', profile: { id: 'u1' }, canParticipate: true }) }));
vi.mock('../components/ui', () => ({ useAsk: () => async () => true, useRun: () => async (f: () => unknown) => f(), useToast: () => () => {} }));

import { InputSettings, UpdateSettings } from './SettingsPage';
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
