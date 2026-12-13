import { afterEach, expect, it, vi } from 'vitest'
import { render, fireEvent, screen, cleanup, waitFor } from '@testing-library/react'
import { empty, inspect, move, parseDocument, serialize, type Story } from './model'
import { capture, destination, media, picture, type StudioContext } from './media'
import { Media } from './MediaPanel'
import { Editor } from './Editor'
import { invoke } from '@tauri-apps/api/core'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('../../lib/native', () => ({ isTauri: true }))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
const scene = {
  id: 'a',
  title: '강가',
  body: '<img> -->',
  memo: '밤',
  lines: [{ speaker: '달', text: '안녕\n반가워' }],
}
it('본문과 삽입 내용, 대사 및 이력을 유지하고 수동 변경은 덮어쓰지 않는다', () => {
  const d = parseDocument('원문\r\n')
  expect(serialize(d)).toBe('원문\r\n')
  d.story.scenes.push(scene)
  d.after = '\n\n![참조](att:1)'
  const content = serialize(d)
  expect(parseDocument(content).story.scenes).toEqual([scene])
  expect(serialize(parseDocument(content))).toBe(content)
  expect(() => parseDocument(content.replace('강가', '강변'))).toThrow()
  expect(() => parseDocument(content + content)).toThrow()
  expect(()=>parseDocument(content + '<!-- /folio-story -->')).toThrow()
  expect(()=>parseDocument(content.replace(':v1 ',':v2 ').replace('<!-- /folio-story -->',''))).toThrow()
  expect(()=>parseDocument('원문\n<!-- folio-story:v1 %7B')).toThrow()
  expect(() => serialize(parseDocument('가'.repeat(400000)))).toThrow()
  const current = parseDocument(content)
  current.story.scenes[0].title = '미래'
  expect(parseDocument(content).story.scenes[0].title).toBe('강가')
  expect(move(['가', '나'], 1, 0)).toEqual(['나', '가'])
})
it('서로 합쳐지는 분기와 순환, 고립, 부분회수를 구분한다', () => {
  const q = (id: string, ...to: string[]) => ({
    id,
    title: id,
    requires: '',
    scene: '',
    branches: to.map((t) => ({ to: t, condition: '' })),
  })
  const s: Story = { ...empty(), quests: [q('a', 'b', 'c'), q('b', 'd'), q('c', 'd'), q('d')] }
  expect(inspect(s)).toEqual([])
  s.quests.push(q('e'))
  s.quests[3] = q('d', 'a')
  s.hints.push({ id: 'h', title: '단서', status: '부분회수', setup: '', payoff: '', memo: '' })
  expect(inspect(s)).toEqual([
    '순환 · a → b → d → a',
    '고립 · e',
    '등록 장면 필요 · 단서',
    '회수 장면 필요 · 단서',
    '부분회수 · 단서',
  ])
})
it('장면 삭제 시 퀘스트와 복선 참조를 정리한다', () => {
  vi.stubGlobal('confirm', () => true)
  const change = vi.fn()
  render(
    <Editor
      story={{
        scenes: [{ ...scene, lines: [] }],
        quests: [{ id: 'b', title: 'b', scene: 'a', requires: '', branches: [] }],
        hints: [{ id: 'c', title: 'c', setup: 'a', payoff: 'a', status: '회수', memo: '' }],
      }}
      change={change}
    />,
  )
  fireEvent.click(screen.getByText('삭제'))
  expect(change.mock.calls[0][0]).toMatchObject({
    scenes: [],
    quests: [{ scene: '' }],
    hints: [{ setup: '', payoff: '' }],
  })
})
it('중지와 취소 시 마이크를 반납하고 취소 결과를 무시한다', () => {
  const stop = vi.fn(),
    done = vi.fn()
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream
  class Recorder {
    state = 'recording'
    onstop?: () => void
    ondataavailable?: (event: { data: Blob }) => void
    start() {}
    stop() {
      this.state = 'inactive'
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['abc']) })
        this.onstop?.()
      })
    }
  }
  vi.stubGlobal('MediaRecorder', Recorder)
  capture(stream, done).cancel()
  capture(stream, done).stop()
  return waitFor(() => {
    expect(done).toHaveBeenCalledTimes(1)
    expect(done.mock.calls[0][0].size).toBe(3)
    expect(stop).toHaveBeenCalled()
  })
})
it('원격 평문 및 URL 키를 차단하고 요청 취소를 Rust에 전달한다', async () => {
  expect(() => destination('http://example.org/v1/images/generations', 'image')).toThrow()
  expect(() => destination('https://example.org/v1/images/generations?secret=x', 'image')).toThrow()
  expect(() => picture(btoa('<svg/>'))).toThrow()
  expect(picture('iVBORw0KGgo=')).toHaveProperty('type', 'image/png')
  const c = new AbortController()
  vi.mocked(invoke).mockResolvedValue('끝')
  const p = media('speech', 'http://127.0.0.1:8000/v1/audio/transcriptions', 'local', '', 'abcd', c.signal)
  c.abort()
  await expect(p).rejects.toThrow()
  expect(invoke).toHaveBeenLastCalledWith('story_cancel', { id: expect.any(String) })
})
const ctx: StudioContext = {
  notify: vi.fn(),
  openSource: vi.fn(),
  generate: vi.fn(),
  providerLabel: '테스트 · 127.0.0.1',
}
it('음성 원문 전송과 정리 결과 삽입은 각각 승인한다', async () => {
  const insert = vi.fn()
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValue(true))
  vi.mocked(ctx.generate).mockResolvedValue('## 목표')
  render(<Media ctx={ctx} insert={insert} verify={async () => {}} attach={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('받아쓰기 검토'), { target: { value: '임시 원문' } })
  fireEvent.click(screen.getByText('기획서로 정리'))
  expect(ctx.generate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('기획서로 정리'))
  expect(await screen.findByDisplayValue('## 목표')).toBeTruthy()
  expect(ctx.generate).toHaveBeenCalledWith(expect.objectContaining({task:'story.voice'}))
  expect(insert).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(/검토한 초안/))
  expect(insert).toHaveBeenCalledWith('## 목표')
})
it('로컬 그림 요청 후 선택한 결과만 첨부한다', async () => {
  vi.stubGlobal('confirm', () => true)
  vi.stubGlobal('createImageBitmap', async () => ({ close: vi.fn() }))
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:test'
      }
      static revokeObjectURL() {}
    },
  )
  vi.mocked(invoke).mockResolvedValue('iVBORw0KGgo=')
  const attach = vi.fn().mockResolvedValue(undefined)
  render(<Media ctx={ctx} insert={vi.fn()} verify={async () => {}} attach={attach} />)
  fireEvent.change(screen.getByLabelText('공급자 형식'), { target: { value: 'sd' } })
  fireEvent.change(screen.getByLabelText('그림 설명'), { target: { value: '산' } })
  fireEvent.click(screen.getByText(/한 장 생성/))
  const choice = await screen.findByText('이 그림 첨부')
  expect(invoke).toHaveBeenCalledWith('story_media', {
    requestData: expect.objectContaining({ input: '산', kind: 'sd' }),
  })
  expect(attach).not.toHaveBeenCalled()
  fireEvent.click(choice)
  await waitFor(() => expect(attach).toHaveBeenCalledTimes(1))
})
