import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../components/ui', () => ({ useToast: () => () => {} }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { CliSettings, cliCommands, type CliInfo } from './CliSettings';

afterEach(cleanup);

const exe = 'C:\\Users\\me\\AppData\\Local\\PlanningTool\\bin\\pt.exe';
const ready = (on_path: boolean): CliInfo => ({ installed: true, exe, dir: exe.replace(/\\pt\.exe$/, ''), version: '0.5.1', on_path, error: null });

describe('설정 → CLI', () => {
  it('설치 상태·버전·PATH 등록 여부와 시작 명령을 보인다', async () => {
    const load = vi.fn(async () => ready(true));
    await act(async () => { render(<CliSettings load={load} desktop />); });
    expect(screen.getByTestId('cli-version').textContent).toBe('0.5.1');
    expect(screen.getByText('등록됨')).toBeTruthy();
    expect(screen.getByText('pt auth login')).toBeTruthy();
    expect(screen.getByText(`claude mcp add planningtool --scope user -- "${exe}" mcp serve`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'PATH에 등록' })).toBeNull();
  });

  it('PATH에 없으면 등록 버튼이 register=true로 다시 부른다', async () => {
    const load = vi.fn(async (register?: boolean) => ready(!!register));
    await act(async () => { render(<CliSettings load={load} desktop />); });
    expect(screen.getByText('등록 안 됨')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PATH에 등록' })); });
    expect(load).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('등록됨')).toBeTruthy();
  });

  it('CLI가 없는 설치본과 브라우저 실행을 구분한다', async () => {
    await act(async () => { render(<CliSettings load={async () => ({ installed: false })} desktop />); });
    expect(screen.getByRole('status').textContent).toContain('CLI가 없습니다');
    cleanup();
    const load = vi.fn();
    render(<CliSettings load={load} desktop={false} />);
    expect(screen.getByRole('status').textContent).toContain('설치한 앱에서만');
    expect(load).not.toHaveBeenCalled();
  });

  it('MCP 등록 명령은 공백 있는 경로도 따옴표로 감싼다', () => {
    const cmds = cliCommands('C:\\Program Files\\PT\\pt.exe').map((c) => c.cmd);
    expect(cmds).toContain('codex mcp add planningtool -- "C:\\Program Files\\PT\\pt.exe" mcp serve');
  });
});
