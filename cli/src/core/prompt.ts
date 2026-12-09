// 비밀 입력: TTY에서 화면에 보이지 않게, 또는 표준 입력 한 줄
import { readFileSync } from 'node:fs';
import { PtError } from './errors';

export function readStdinLine(): string {
  const text = readFileSync(0, 'utf8');
  const line = text.split(/\r?\n/)[0] ?? '';
  if (!line) throw new PtError('USAGE', '표준 입력이 비어 있습니다.');
  return line;
}

export function promptHidden(label: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new PtError('USAGE', '비대화형 실행입니다. 비밀번호는 --password-stdin으로 넘기세요.');
  return new Promise((resolve, reject) => {
    process.stderr.write(label);
    let buf = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (s: string) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') { done(); resolve(buf); return; }
        if (ch === '\u0003') { done(); reject(new PtError('USAGE', '취소했습니다.')); return; }
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    const done = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
    };
    stdin.on('data', onData);
  });
}

export async function promptLine(label: string): Promise<string> {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try { return (await rl.question(label)).trim(); } finally { rl.close(); }
}
