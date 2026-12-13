// 패치 내역 원본(app/src/whatsnew/releaseNotes.json)을 읽어 검사하고 릴리스 글을 만든다.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanReleaseNotes, releaseNoteMarkdown, releaseNoteProblems } from '../../app/src/whatsnew/notes.ts';
import { RELEASE_REPO } from './updater.mjs';

/** 문제가 있으면 고칠 점을 모두 적어 던진다 */
export function releaseNotesFor(root, version) {
  const dir = join(root, 'app', 'src', 'whatsnew');
  let raw;
  try { raw = JSON.parse(readFileSync(join(dir, 'releaseNotes.json'), 'utf8')); } catch (e) {
    throw new Error(`패치 내역(app/src/whatsnew/releaseNotes.json)을 읽지 못했습니다: ${e.message}`);
  }
  const problems = releaseNoteProblems(raw, version, readdirSync(join(dir, 'images')));
  if (problems.length) throw new Error(`패치 내역을 고쳐 주세요(README "패치 내역 쓰기"):\n${problems.map((p) => `- ${p}`).join('\n')}`);
  const notes = cleanReleaseNotes(raw);
  const at = notes.findIndex((n) => n.version === version);
  return {
    markdown: releaseNoteMarkdown(notes[at], `https://raw.githubusercontent.com/${RELEASE_REPO}/v${version}/app/src/whatsnew/images`),
    // 여러 버전을 건너뛴 앱도 설치 전에 볼 수 있게 최근 12개
    recent: notes.slice(at, at + 12),
  };
}
