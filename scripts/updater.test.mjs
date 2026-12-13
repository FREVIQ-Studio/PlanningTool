import { describe, expect, it } from 'vitest';
import { latestJson, updaterBuildConfig } from './lib/updater.mjs';

describe('updater 빌드 설정', () => {
  it('공개 키와 서명 키가 모두 있어야 업데이트 파일을 만든다', () => {
    const conf = { plugins: { updater: { pubkey: 'PUB' } } };
    expect(updaterBuildConfig(conf, { TAURI_SIGNING_PRIVATE_KEY: 'k' }).bundle).toEqual({ createUpdaterArtifacts: true });
    expect(updaterBuildConfig(conf, {}).bundle).toBeNull();
    expect(updaterBuildConfig(conf, {}).warning).toContain('서명 키');
    expect(updaterBuildConfig({ plugins: { updater: { pubkey: '' } } }, {})).toEqual({ bundle: null, warning: '' });
    expect(() => updaterBuildConfig({ plugins: { updater: { pubkey: '' } } }, { TAURI_SIGNING_PRIVATE_KEY: 'k' })).toThrow(/pubkey/);
  });
  it('latest.json은 공개 저장소 릴리스 주소를 가리킨다', () => {
    const j = latestJson({ version: '0.3.0', pubDate: '2026-12-09T00:00:00Z', installerName: 'PlanningTool_0.3.0_x64-setup.exe', signature: 'c2ln\n' });
    expect(j.platforms['windows-x86_64'].url).toBe('https://github.com/FREVIQ-Studio/PlanningTool/releases/download/v0.3.0/PlanningTool_0.3.0_x64-setup.exe');
    expect(j.platforms['windows-x86_64'].signature).toBe('c2ln');
    expect(j.folio_notes).toEqual([]);
    expect(() => latestJson({ version: 'v1', pubDate: '', installerName: 'x', signature: 's' })).toThrow();
    expect(() => latestJson({ version: '0.3.0', pubDate: '', installerName: 'x', signature: 'untrusted comment: rsign encrypted secret key' })).toThrow();
  });
});
