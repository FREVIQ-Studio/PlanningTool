import { z } from 'zod'
import { decodeBook, scenarioMarker } from '../../../app/src/scenario/model'
import { inspect, parseDocument } from '../../../app/src/ai-studio/story/model'
import { cmd, A } from '../registry/types'
import { docRow, revRow } from '../core/resolve'
import { PtError } from '../core/errors'
import { revContent } from './doc'

export const storyCommands = [
  cmd({
    name: 'story.check',
    summary: '시나리오 조회 및 퀘스트 순환·고립과 미회수 복선 검사',
    risk: 'R',
    untrusted: true,
    positional: ['target'],
    args: z.object({
      target: A.ref('DOC-42'),
      rev: z.union([z.string(), z.number()]).optional(),
      full: A.bool('장면·대사·분기 원문 포함'),
    }),
    async run(ctx, a) {
      const d = await docRow(ctx, a.target)
      const rev = await revRow(ctx, d, a.rev)
      const { content } = await revContent(ctx, rev.id)
      try {
        const book = decodeBook(content)
        if (!book && content.startsWith(scenarioMarker)) throw Error()
        const { story, existing } = book
          ? { story: { scenes: book.chapters.flatMap(c => c.scenes), quests: book.quests, hints: book.hints }, existing: true }
          : parseDocument(content)
        return {
          data: {
            document_id: d.id,
            revision_id: rev.id,
            existing,
            scenes: story.scenes.length,
            quests: story.quests.length,
            hints: story.hints.length,
            problems: inspect(story),
            story: a.full ? story : undefined,
          },
        }
      } catch {
        throw new PtError('INVALID', '시나리오 구역을 확인하세요.')
      }
    },
  }),
]
