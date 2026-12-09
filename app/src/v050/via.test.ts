import { describe, expect, it } from 'vitest';
import { viaLabel } from './via';

describe('viaLabel', () => {
  it('CLI·MCP·에이전트를 짧게 보인다', () => {
    expect(viaLabel({ via: 'planningtool-cli/0.5.0; via=cli; agent=claude-code' })).toBe('CLI · claude-code');
    expect(viaLabel({ via: 'planningtool-cli/0.5.0; via=mcp' })).toBe('MCP');
    expect(viaLabel({ via: 'planningtool-cli/0.5.0; via=cli' })).toBe('CLI');
  });
  it('모르는 값이나 없으면 null', () => {
    expect(viaLabel(null)).toBeNull();
    expect(viaLabel({ via: 'curl/8' })).toBeNull();
    expect(viaLabel({ via: 3 })).toBeNull();
  });
  it('에이전트 이름의 이상한 글자는 지운다', () => {
    expect(viaLabel({ via: 'planningtool-cli/0.5.0; via=cli; agent=<img src=x>' })).toBe('CLI · imgsrcx');
  });
});
