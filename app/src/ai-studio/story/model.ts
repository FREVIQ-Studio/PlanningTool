import { z } from 'zod'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const title = z.string().max(160)
const item = z.object({ id, title })
export const statuses = ['등록', '부분회수', '회수', '미회수'] as const
export const schema = z.object({
  scenes: z.array(
    item.extend({
      body: z.string(),
      memo: z.string(),
      lines: z.array(z.object({ speaker: title, text: z.string() })),
    }),
  ),
  quests: z
    .array(
      item.extend({
        requires: z.string(),
        scene: z.string(),
        branches: z.array(z.object({ to: id, condition: z.string() })),
      }),
    )
    .max(500),
  hints: z.array(
    item.extend({ status: z.enum(statuses), setup: z.string(), payoff: z.string(), memo: z.string() }),
  ),
})
export type Story = z.infer<typeof schema>
export const empty = (): Story => ({ scenes: [], quests: [], hints: [] })
export function move<T>(items: T[], from: number, to: number) {
  const result = items.slice()
  if (from >= 0 && from < items.length && to >= 0 && to < items.length)
    result.splice(to, 0, ...result.splice(from, 1))
  return result
}

export function inspect(story: Story) {
  const { quests, scenes, hints } = story
  const map = new Map(quests.map((q) => [q.id, q]))
  const incoming = new Set(quests.flatMap((q) => q.branches.map((b) => b.to)))
  const problems: string[] = []
  const path: string[] = [],
    seen = new Set<string>()
  const name = (key: string) => map.get(key)?.title || key
  function visit(key: string) {
    if (path.includes(key)) {
      problems.push('순환 · ' + [...path.slice(path.indexOf(key)), key].map(name).join(' → '))
      return
    }
    if (seen.has(key)) return
    seen.add(key)
    path.push(key)
    for (const edge of map.get(key)?.branches ?? []) {
      if (!map.has(edge.to)) problems.push('연결 대상 없음 · ' + name(key))
      else visit(edge.to)
    }
    path.pop()
  }
  const linked = (key: string) => scenes.some((s) => s.id === key)
  for (const q of quests) {
    if (!incoming.has(q.id) && !q.branches.length) problems.push('고립 · ' + name(q.id))
    if (q.scene && !linked(q.scene)) problems.push('장면 없음 · ' + name(q.id))
    visit(q.id)
  }
  for (const h of hints) {
    if (!linked(h.setup)) problems.push('등록 장면 필요 · ' + h.title)
    if ((h.payoff || ['회수', '부분회수'].includes(h.status)) && !linked(h.payoff))
      problems.push('회수 장면 필요 · ' + h.title)
    if (h.status !== '회수') problems.push(h.status + ' · ' + h.title)
  }
  return problems
}

// Keep the readable portion and its source together. Refuse to overwrite manual edits.
const start = '<!-- folio-story:v1 '
const end = '<!-- /folio-story -->'
const plain = (v: string) => v.replace(/[\r\n]+/g, ' ').replace(/([\\`*_{}[\]()<>#+.!|~&-])/g, '\\$1')
function render(s: Story) {
  const scene = (key: string) => plain(s.scenes.find((x) => x.id === key)?.title || '—')
  const out = ['## 시나리오']
  s.scenes.forEach((x, i) => {
    out.push('### ' + (i + 1) + '. ' + plain(x.title), plain(x.body))
    for (const l of x.lines) out.push('**' + plain(l.speaker) + '**  ' + plain(l.text))
    if (x.memo) out.push('> 메모 · ' + plain(x.memo))
  })
  if (s.quests.length) out.push('## 퀘스트')
  for (const q of s.quests) {
    out.push('### ' + plain(q.title), '선행 조건 · ' + plain(q.requires) + ' / 장면 · ' + scene(q.scene))
    for (const b of q.branches)
      out.push(
        '- ' +
          plain(b.condition || '항상') +
          ' → ' +
          plain(s.quests.find((x) => x.id === b.to)?.title || '연결 없음'),
      )
  }
  if (s.hints.length) out.push('## 복선')
  for (const h of s.hints)
    out.push(
      '- ' +
        h.status +
        ' · ' +
        plain(h.title) +
        ' (' +
        scene(h.setup) +
        ' → ' +
        scene(h.payoff) +
        ') ' +
        plain(h.memo),
    )
  return out.join('\n\n')
}
function block(s: Story) {
  const data = encodeURIComponent(JSON.stringify(s)).replaceAll('-', '%2D')
  return start + data + ' -->\n\n' + render(s) + '\n\n' + end
}
export function parseDocument(content: string) {
  const i = content.indexOf(start)
  const markers = content.match(/<!--[^>\n]*?\bfolio[\s_-]*story\b/gi) ?? []
  if (i < 0 && !content.includes(end) && !markers.length)
    return { before: content, story: empty(), after: '', existing: false }
  try {
    const story = schema.parse(
      JSON.parse(
        decodeURIComponent(content.slice(i + start.length, content.indexOf(' -->', i + start.length))),
      ),
    )
    for (const list of [story.scenes, story.quests, story.hints])
      if (new Set(list.map((x) => x.id)).size !== list.length) throw Error()
    const section = block(story)
    if (
      i < 0 ||
      markers.length !== 2 ||
      content.lastIndexOf(end) !== content.indexOf(end) ||
      !content.startsWith(section, i) ||
      content.indexOf(start, i + 1) >= 0 ||
      content.indexOf(end) !== i + section.length - end.length
    )
      throw Error()
    return { before: content.slice(0, i), story, after: content.slice(i + section.length), existing: true }
  } catch {
    throw Error('시나리오 구역이 직접 수정되었거나 손상되었습니다. 기획서 이력에서 원문을 확인하세요.')
  }
}
export function serialize(doc: ReturnType<typeof parseDocument>) {
  if (/<!--[^>\n]*?\bfolio[\s_-]*story\b/i.test(doc.before + '\n' + doc.after))
    throw Error('시나리오 구역 표시가 본문에 있습니다.')
  const present =
    doc.existing || doc.story.scenes.length + doc.story.quests.length + doc.story.hints.length > 0
  const content =
    doc.before +
    (present ? (!doc.existing && doc.before ? '\n\n' : '') + block(schema.parse(doc.story)) : '') +
    doc.after
  if (new TextEncoder().encode(content).length > 1024 * 1024)
    throw Error('기획서 크기가 1MB를 넘습니다. 내용을 나누세요.')
  parseDocument(content)
  return content
}
