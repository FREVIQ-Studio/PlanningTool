// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cleanReleaseNotes, releaseNoteMarkdown, releaseNoteProblems } from '../app/src/whatsnew/notes.ts';
import { releaseNotesFor } from './lib/release-notes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const note = (over = {}) => ({ version: '0.9.0', date: '2026-12-20', title: '큰 제목', new: [{ title: '기능', text: '설명' }], improved: [], fixed: [], ...over });

describe('패치 내역 원본', () => {
  it('지금 버전의 패치 내역이 있고 형식이 맞다(버전을 올리면 releaseNotes.json도 채운다)', () => {
    const raw = JSON.parse(readFileSync(join(root, 'app/src/whatsnew/releaseNotes.json'), 'utf8'));
    expect(releaseNoteProblems(raw, appVersion, readdirSync(join(root, 'app/src/whatsnew/images')))).toEqual([]);
    expect(cleanReleaseNotes(raw)).toHaveLength(raw.length);
  });

  it('버전이 없거나 비어 있으면 알려 준다', () => {
    expect(releaseNoteProblems([note()], '0.9.1', []).join()).toContain('0.9.1: 패치 내역이 없습니다');
    expect(releaseNoteProblems([note({ new: [] })], '0.9.0', []).join()).toContain('비어 있습니다');
    expect(() => releaseNotesFor(root, '99.0.0')).toThrow(/99\.0\.0: 패치 내역이 없습니다/);
  });

  it('개발 표현, 순서, 이미지, 빈 제목을 잡는다', () => {
    const bad = (over) => releaseNoteProblems([note(over)], '0.9.0', ['a.png']);
    expect(bad({ title: '수정 (#63)' })).toHaveLength(1);
    expect(bad({ summary: 'RPC를 바꿈' })).toHaveLength(1);
    expect(bad({ summary: '8a1b2d7 반영' })).toHaveLength(1);
    expect(bad({ fixed: [{ title: '' }] })).toHaveLength(1);
    expect(bad({ image: { file: 'b.png', alt: '화면' } })).toHaveLength(1);
    expect(bad({ image: { file: 'a.png', alt: '화면' } })).toEqual([]);
    expect(releaseNoteProblems([note(), note({ version: '0.10.0' })], '0.9.0', [])).toHaveLength(1);
  });

  it('같은 원본으로 릴리스 글과 latest.json 내용을 만든다', () => {
    const md = releaseNoteMarkdown(cleanReleaseNotes([note({ image: { file: 'a.png', alt: '화면' } })])[0], 'https://x');
    expect(md).toBe('**큰 제목**\n\n![화면](https://x/a.png)\n\n## 새 기능\n\n- **기능**: 설명\n');
    const { markdown, recent } = releaseNotesFor(root, '0.7.2');
    expect(markdown).toContain('## 고친 것');
    expect(recent[0].version).toBe('0.7.2');
    expect(recent.some((n) => n.version === '0.8.0')).toBe(false);
  });

  it('latest.json에서 온 이상한 값은 버린다', () => {
    expect(cleanReleaseNotes(undefined)).toEqual([]);
    expect(cleanReleaseNotes([null, 3, { version: 'x' }, note({ new: 'x' }), note({ image: { file: '../a.png', alt: 'a' } })])).toEqual([note()]);
  });
});
