// @vitest-environment node
import { expect, it } from 'vitest'
import { newBook, validated } from '../../app/src/scenario/model'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureBuilt, makeHome, runPt } from './helpers'
import { parseDocument, serialize } from '../../app/src/ai-studio/story/model'
// @ts-expect-error PGlite helper has no declarations
import { startLite } from '../../scripts/lite/postgrest-lite.mjs'

it('pt story check reads a real draft through the local permission layer', async () => {
  ensureBuilt()
  const home = makeHome()
  const lite = await startLite()
  try {
    const user = await lite.createUser('story_writer', { role: 'editor' })
    const pt = (args: string[], stdin?: string) =>
      runPt(home.env, ['--profile', 'studio', ...args], { stdin })
    const login = await pt(
      ['auth', 'login', '--url', lite.url, '--key', lite.key, '--email', user.email, '--password-stdin'],
      user.password + '\n',
    )
    expect(login.code).toBe(0)
    const d = parseDocument('가상 기획서')
    d.story.quests.push({ id: 'q1', title: '섬', requires: '', scene: '', branches: [] })
    const path = join(home.dir, 'story.md')
    writeFileSync(path, serialize(d))
    const created = await pt([
      'doc',
      'create',
      '--title',
      '가상 문서',
      '--discipline',
      'dev',
      '--body-file',
      path,
    ])
    expect(created.code).toBe(0)
    const id = created.out.data.id ?? created.out.data.document_id
    const result = await pt(['story', 'check', String(id), '--rev', 'r1', '--full'])
    expect(result.code).toBe(0)
    expect(result.out.data).toMatchObject({
      existing: true,
      quests: 1,
      problems: ['고립 · 섬'],
      story: d.story,
    })
    const book = newBook()
    book.chapters[0].scenes[0].body = '항구로 떠났다.'
    writeFileSync(path, validated(book))
    const manuscript = await pt(['doc', 'create', '--title', '가상 원고', '--discipline', 'dev', '--body-file', path])
    expect(manuscript.code).toBe(0)
    const target = manuscript.out.data.id ?? manuscript.out.data.document_id
    const check = await pt(['story', 'check', String(target), '--rev', 'r1', '--full'])
    expect(check.out.data).toMatchObject({ existing: true, scenes: 1, story: { scenes: book.chapters[0].scenes } })
    // 글만 고치면 구조 위치가 어긋난다: 저장 전에 막고 리비전을 만들지 않는다
    const file = join(home.dir, 'pulled.md')
    expect((await pt(['doc', 'pull', String(target), '--out', file])).code).toBe(0)
    const pulled = readFileSync(file, 'utf8')
    for (const broken of [pulled.replace('항구로 떠났다.', '항구에서 돌아왔다고 한다.'), pulled.replace(/<!-- folio-[\s\S]*?-->/g, '')]) {
      writeFileSync(file, broken)
      const push = await pt(['doc', 'push', file])
      expect(push.code).not.toBe(0)
      expect(push.out.error.message).toContain('집필 화면')
    }
    expect((await pt(['story', 'check', String(target)])).out.data).toMatchObject({ existing: true, scenes: 1 })
  } finally {
    await lite.close()
    home.cleanup()
  }
}, 90000)
