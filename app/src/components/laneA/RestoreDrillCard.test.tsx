import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rpc: vi.fn(), isAdminRole: true }));
vi.mock('../../lib/api', () => ({ rpc: h.rpc }));
vi.mock('../../auth/AuthProvider', () => ({ useAuth: () => ({ isAdminRole: h.isAdminRole, offline: false }) }));
import { backupLabel, RestoreDrillCard } from './RestoreDrillCard';

const ok = {
  drilled_at: '2026-12-12T03:00:00Z', ok: true, backup_stamp: '2026-12-12.115900', tables: 61, total_rows: 4321,
  changed_tables: 2, files: 12, file_rows: 12, failed: [],
};
const show = () => render(<QueryClientProvider client={new QueryClient()}><RestoreDrillCard /></QueryClientProvider>);
beforeEach(() => { h.rpc.mockReset(); h.isAdminRole = true; });
afterEach(cleanup);

describe('복구 시험 결과', () => {
  it('백업 이름을 읽기 쉽게 바꾼다', () => {
    expect(backupLabel('2026-12-12.115900')).toBe('2026-12-12 11:59 백업');
    expect(backupLabel('2026-12-12.115900-2')).toBe('2026-12-12 11:59 백업');
    expect(backupLabel('2026-12-12')).toBe('2026-12-12 첫 백업');
    expect(backupLabel(null)).toBe('고르기 전에 멈춤');
  });

  it('시각·시험한 백업·대조 결과를 보여 주고 복구 버튼은 없다', async () => {
    h.rpc.mockResolvedValue({ drills: [ok] });
    show();
    expect(await screen.findByText('통과')).toBeTruthy();
    expect(screen.getByText('2026-12-12 11:59 백업')).toBeTruthy();
    expect(screen.getByText('표 61개 · 4,321행 · 백업 뒤 바뀐 표 2개')).toBeTruthy();
    expect(screen.getByText('파일 12개 일치')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('최근 시험이 실패면 옛 성공 대신 실패를 앞에 보여 준다', async () => {
    h.rpc.mockResolvedValue({ drills: [{ ...ok, ok: false, tables: null, total_rows: null, files: null, file_rows: null, failed: ['풀기'] }, ok] });
    show();
    expect(await screen.findByText('실패')).toBeTruthy();
    expect(screen.getByText('풀기')).toBeTruthy();
    expect(screen.getAllByText('하지 못함')).toHaveLength(2);
    expect(screen.getByText(/이전 시험: .*통과/)).toBeTruthy();
  });

  it('옛 서버면 안내만, 다른 오류는 오류로 보여 준다', async () => {
    h.rpc.mockRejectedValue(Object.assign(new Error('없음'), { code: 'PGRST202' }));
    show();
    expect(await screen.findByText(/Folio 서버를 업데이트하면/)).toBeTruthy();
    cleanup();
    h.rpc.mockRejectedValue(Object.assign(new Error('끊김'), { code: 'ERR' }));
    show();
    expect(await screen.findByText(/끊김/)).toBeTruthy();
  });

  it('관리자가 아니면 부르지도 않는다', () => {
    h.isAdminRole = false;
    show();
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
