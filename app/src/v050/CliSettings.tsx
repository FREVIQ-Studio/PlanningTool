// v0.5.1 설정 → CLI 칸: 앱에 들어 있는 pt.exe의 설치 상태·버전·PATH 등록 여부와 시작 명령.
// 설치기(NSIS 훅)가 PATH를 등록하고, 여기서 다시 등록할 수 있다. 명령은 Rust cli_info가 pt.exe __path로 확인한다.
import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Copy, RefreshCw, Terminal } from 'lucide-react';
import { Badge, Button, Card } from '../components/ui/index';
import { useToast } from '../components/ui';
import { isTauri } from '../lib/native';
import './CliSettings.css';

export type CliInfo =
  | { installed: false }
  | { installed: true; exe: string; dir: string; version: string | null; on_path: boolean; error: string | null };

export const loadCliInfo = (register = false) => invoke<CliInfo>('cli_info', { register });

const q = (p: string) => `"${p}"`;

export function cliCommands(exe: string) {
  return [
    { label: '로그인 (새 PowerShell 창에서, 앱 승인 창이 뜹니다)', cmd: 'pt auth login' },
    { label: '확인', cmd: 'pt auth whoami' },
    { label: 'Claude Code에 MCP 등록', cmd: `claude mcp add planningtool --scope user -- ${q(exe)} mcp serve` },
    { label: 'Codex에 MCP 등록', cmd: `codex mcp add planningtool -- ${q(exe)} mcp serve` },
  ];
}

type State = { kind: 'loading' } | { kind: 'ready'; info: CliInfo } | { kind: 'error'; message: string };

export function CliSettings({ load = loadCliInfo, desktop = isTauri }: { load?: (register?: boolean) => Promise<CliInfo>; desktop?: boolean }) {
  const toast = useToast();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const refresh = useCallback(async (register = false) => {
    setState({ kind: 'loading' });
    try { setState({ kind: 'ready', info: await load(register) }); } catch (e) { setState({ kind: 'error', message: String((e as Error)?.message ?? e) }); }
  }, [load]);
  useEffect(() => { if (desktop) void refresh(); }, [desktop, refresh]);

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast('복사했습니다.'); } catch (e) { toast((e as Error).message, 'err'); }
  };

  return <Card className="settings-cli">
    <h3><Terminal size={16} /> CLI (pt)</h3>
    <p className="small muted">AI 에이전트(Claude Code, Codex 등)와 터미널에서 Folio를 다루는 명령입니다. 앱을 설치·업데이트하면 함께 설치·갱신됩니다.</p>
    {!desktop && <p className="small" role="status">설치한 앱에서만 확인할 수 있습니다.</p>}
    {desktop && state.kind === 'loading' && <p className="small" role="status">확인 중…</p>}
    {desktop && state.kind === 'error' && <p className="small settings-error" role="alert">CLI 상태를 확인하지 못했습니다. ({state.message.slice(0, 160)})</p>}
    {desktop && state.kind === 'ready' && !state.info.installed && <p className="small" role="status">
      이 설치본에는 CLI가 없습니다. 최신 버전으로 업데이트하세요.
    </p>}
    {desktop && state.kind === 'ready' && state.info.installed && <CliReady info={state.info} onRegister={() => void refresh(true)} onCopy={copy} />}
    {desktop && <Button onClick={() => void refresh()} disabled={state.kind === 'loading'}><RefreshCw size={14} /> 다시 확인</Button>}
  </Card>;
}

function CliReady({ info, onRegister, onCopy }: { info: Extract<CliInfo, { installed: true }>; onRegister: () => void; onCopy: (t: string) => void }) {
  return <>
    <dl className="settings-cli-facts small">
      <dt>버전</dt><dd data-testid="cli-version">{info.version ?? '알 수 없음'}</dd>
      <dt>위치</dt><dd><code>{info.exe}</code></dd>
      <dt>PATH</dt><dd>
        {info.on_path ? <Badge tone="ok">등록됨</Badge> : <Badge tone="warn">등록 안 됨</Badge>}
        {!info.on_path && <Button onClick={onRegister}>PATH에 등록</Button>}
      </dd>
    </dl>
    {info.error && <p className="small settings-error" role="alert">{info.error}</p>}
    <p className="small muted">PATH 변경은 <strong>새로 연 터미널</strong>부터 적용됩니다. 이미 열려 있던 창에서는 <code>pt</code>를 찾지 못할 수 있습니다.</p>
    <ul className="settings-cli-cmds">
      {cliCommands(info.exe).map((c) => <li key={c.cmd}>
        <span className="small">{c.label}</span>
        <span className="row gap"><code>{c.cmd}</code>
          <Button aria-label={`${c.label} 명령 복사`} onClick={() => onCopy(c.cmd)}><Copy size={14} /></Button></span>
      </li>)}
    </ul>
  </>;
}
