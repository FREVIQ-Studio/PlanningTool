// v0.5.0 이력의 경로 표시: change_log.data.via = "planningtool-cli/0.5.0; via=cli|mcp; agent=claude-code"
export function viaLabel(data: Record<string, unknown> | null | undefined): string | null {
  const raw = typeof data?.via === 'string' ? data.via : '';
  if (!raw) return null;
  const parts = Object.fromEntries(raw.split(';').map((s) => s.trim()).filter((s) => s.includes('=')).map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)] as [string, string]));
  const kind = parts.via === 'mcp' ? 'MCP' : raw.startsWith('planningtool-cli/') ? 'CLI' : null;
  if (!kind) return null;
  const agent = (parts.agent ?? '').replace(/[^\w.-]/g, '').slice(0, 40);
  return agent ? `${kind} · ${agent}` : kind;
}
