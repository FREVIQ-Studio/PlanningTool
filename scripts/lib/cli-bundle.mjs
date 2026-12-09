// 앱 설치 파일에 넣을 CLI 파일 목록 (scripts/build-cli-sea.mjs 결과 → 설치 폴더 bin\).
// src-tauri/windows/hooks.nsh가 bin\pt.exe로 사용자 PATH를 등록·해제한다.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const CLI_BIN_FILES = ['pt.exe', 'keyring.node', 'planningtool.cmd'];

export function cliResources(root, { check = true } = {}) {
  const src = join(root, 'cli', 'dist-sea', 'bin');
  const map = {};
  for (const name of CLI_BIN_FILES) {
    const p = join(src, name);
    if (check && !existsSync(p)) throw new Error(`${p}가 없습니다. node scripts/build-cli-sea.mjs를 먼저 실행하세요.`);
    map[p.replace(/\\/g, '/')] = `bin/${name}`;
  }
  return map;
}
