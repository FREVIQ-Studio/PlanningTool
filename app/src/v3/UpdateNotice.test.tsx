import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateNotice, checkForUpdatesNow, installUpdateNow, type AvailableUpdate, type UpdaterApi } from './UpdateNotice';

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
    await act(async () => { render(<UpdateNotice api={api} notify={() => {}} />); });
    expect(screen.getByRole('status').textContent).toContain('0.3.1');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /지금 업데이트/ })); });
    expect(install).toHaveBeenCalled();
    expect(api.relaunch).toHaveBeenCalled();
  });

  it('키가 없는 빌드(비활성)에서는 확인하지 않는다', async () => {
    const check = vi.fn(async () => null);
    const { api } = fakeApi({ enabled: async () => false, check });
    await act(async () => { render(<UpdateNotice api={api} notify={() => {}} />); });
    expect(check).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('확인 실패는 조용히 넘어가고, 나중에를 누르면 숨긴다', async () => {
    const failing = fakeApi({ check: async () => { throw new Error('offline'); } });
    await act(async () => { render(<UpdateNotice api={failing.api} notify={() => {}} />); });
    expect(screen.queryByRole('status')).toBeNull();
    cleanup();
    const { api } = fakeApi();
    await act(async () => { render(<UpdateNotice api={api} notify={() => {}} />); });
    fireEvent.click(screen.getByRole('button', { name: '나중에' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('설치 실패는 오류로 보여 준다', async () => {
    const { api } = fakeApi({ check: async () => ({ version: '0.3.1', install: async () => { throw new Error('signature mismatch'); } }) });
    await act(async () => { render(<UpdateNotice api={api} notify={() => {}} />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /지금 업데이트/ })); });
    expect(screen.getByRole('alert').textContent).toContain('설치하지 못했습니다');
    expect(api.relaunch).not.toHaveBeenCalled();
  });

  it('새 버전을 찾으면 Windows 알림을 보낸다', async () => {
    const { api } = fakeApi();
    const notify = vi.fn();
    await act(async () => { render(<UpdateNotice api={api} notify={notify} />); });
    expect(notify).toHaveBeenCalledWith('0.3.1');
  });

  it('저장하지 않은 편집이 있으면 경고하고, 취소하면 설치하지 않는다', async () => {
    const { api, install } = fakeApi();
    const confirm = vi.fn(async () => false);
    await act(async () => { render(<UpdateNotice api={api} notify={() => {}} pending={() => ["기획서 '전투'"]} confirm={confirm} />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /지금 업데이트/ })); });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("기획서 '전투'"));
    expect(install).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /지금 업데이트/ })); });
    expect(install).toHaveBeenCalled();
    expect(api.relaunch).toHaveBeenCalled();
  });

  it('저장하지 않은 편집이 없으면 묻지 않고 설치한다', async () => {
    const { api, install } = fakeApi();
    const confirm = vi.fn(async () => false);
    await act(async () => { render(<UpdateNotice api={api} notify={() => {}} pending={() => []} confirm={confirm} />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /지금 업데이트/ })); });
    expect(confirm).not.toHaveBeenCalled();
    expect(install).toHaveBeenCalled();
  });
});

describe('useUnsavedGuard', () => {
  it('편집 중인 동안만 등록된다', async () => {
    const { useUnsavedGuard, unsavedEdits } = await import('../lib/unsaved');
    function Ed({ dirty }: { dirty: boolean }) { useUnsavedGuard(dirty, '기획서 A'); return null; }
    const r = render(<Ed dirty={false} />);
    expect(unsavedEdits()).toEqual([]);
    r.rerender(<Ed dirty />);
    expect(unsavedEdits()).toEqual(['기획서 A']);
    r.unmount();
    expect(unsavedEdits()).toEqual([]);
  });
});

describe('설정 화면의 업데이트 확인 (v0.3.4)', () => {
  it('최신이면 latest, 새 버전이면 숨긴 배너도 다시 띄우고 같은 설치 흐름(저장 안 된 편집 경고)을 쓴다', async () => {
    let next: AvailableUpdate | null = null;
    const install = vi.fn(async () => {});
    const { api } = fakeApi({ check: async () => next });
    const confirm = vi.fn(async () => false);
    await act(async () => { render(<UpdateNotice api={api} notify={() => {}} pending={() => ['기획서 12']} confirm={confirm} />); });
    expect(await checkForUpdatesNow()).toEqual({ kind: 'latest' });
    next = { version: '0.3.5', install };
    let result;
    await act(async () => { result = await checkForUpdatesNow(); });
    expect(result).toEqual({ kind: 'available', version: '0.3.5' });
    expect(screen.getByRole('status').textContent).toContain('0.3.5');
    await act(async () => { await installUpdateNow(); });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('기획서 12'));
    expect(install).not.toHaveBeenCalled();
  });

  it('확인 실패는 error로 돌려준다', async () => {
    const { api } = fakeApi({ check: async () => { throw new Error('timeout'); } });
    await act(async () => { render(<UpdateNotice api={api} notify={() => {}} />); });
    expect(await checkForUpdatesNow()).toEqual({ kind: 'error', message: 'timeout' });
  });
});
