#!/usr/bin/env node
// 운영 스크립트 인코딩 검사 (설계 12.2, 14 "운영 스크립트 검사").
//   *.bat  : 영문·숫자 등 ASCII만, CRLF 줄바꿈 (cmd가 CP949로 읽는다)
//   *.ps1  : UTF-8 BOM (Windows PowerShell 5.1은 BOM 없는 UTF-8을 CP949로 읽는다)
// 사용: node messenger/installer/tools/check-encoding.mjs [--fix]
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fix = process.argv.includes('--fix');
const problems = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else check(p);
  }
}

function check(p) {
  const ext = extname(p).toLowerCase();
  if (ext !== '.bat' && ext !== '.ps1') return;
  let buf = readFileSync(p);
  const rel = p.slice(root.length + 1);
  if (ext === '.bat') {
    const bad = buf.findIndex((b) => b > 0x7e || (b < 0x20 && b !== 0x0d && b !== 0x0a && b !== 0x09));
    if (bad >= 0) problems.push(`${rel}: ASCII가 아닌 바이트(위치 ${bad})`);
  }
  if (ext === '.ps1') {
    const hasBom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    if (!hasBom) {
      if (fix) { buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buf]); writeFileSync(p, buf); }
      else problems.push(`${rel}: UTF-8 BOM 없음`);
    }
  }
  const text = buf.toString('latin1');
  if (/(^|[^\r])\n/.test(text)) {
    if (fix) { writeFileSync(p, Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'latin1')); }
    else if (ext === '.bat') problems.push(`${rel}: LF 줄바꿈(CRLF가 필요)`);
  }
}

walk(root);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`ok: ${root}${fix ? ' (fixed)' : ''}`);
