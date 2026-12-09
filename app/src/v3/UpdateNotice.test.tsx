import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateNotice, type UpdaterApi } from './UpdateNotice';

afterEach(cleanup);

function fakeApi(over: Partial<UpdaterApi> = {}) {
  const install = vi.fn(async (progress: (d: number, t: number | null) => void) => { progress(50, 100); progress(100, 100); });
  const api: UpdaterApi = {
    enabled: async () => true,
    check: async () => ({ version: '0.3.1', install }),
    relaunch: vi.fn(async () => {}),
    ...over,
  };
  return { api, install };
}

describe('UpdateNotice', () => {
  it('새 버전이 있으면 알림을 띄우고 누르면 설치 후 다시 시작한다', async () => {
    const { api, install } = fakeApi();
    await act(async () => { render(<UpdateNotice api={api} />); });
    expect(screen.getByRole('status').textContent).toContain('0.3.1');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /지금 업데이트/ })); });
    expect(install).toHaveBeenCalled();
    expect(api.relaunch).toHaveBeenCalled();
  });

  it('키가 없는 빌드(비활성)에서는 확인하지 않는다', async () => {
    const check = vi.fn(async () => null);
    const { api } = fakeApi({ enabled: async () => false, check });
    await act(async () => { render(<UpdateNotice api={api} />); });
    expect(check).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('확인 실패는 조용히 넘어가고, 나중에를 누르면 숨긴다', async () => {
    const failing = fakeApi({ check: async () => { throw new Error('offline'); } });
    await act(async () => { render(<UpdateNotice api={failing.api} />); });
    expect(screen.queryByRole('status')).toBeNull();
    cleanup();
    const { api } = fakeApi();
    await act(async () => { render(<UpdateNotice api={api} />); });
    fireEvent.click(screen.getByRole('button', { name: '나중에' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('설치 실패는 오류로 보여 준다', async () => {
    const { api } = fakeApi({ check: async () => ({ version: '0.3.1', install: async () => { throw new Error('signature mismatch'); } }) });
    await act(async () => { render(<UpdateNotice api={api} />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /지금 업데이트/ })); });
    expect(screen.getByRole('alert').textContent).toContain('설치하지 못했습니다');
    expect(api.relaunch).not.toHaveBeenCalled();
  });
});
