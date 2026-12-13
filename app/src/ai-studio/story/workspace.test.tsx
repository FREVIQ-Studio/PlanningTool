import { expect, it, vi, afterEach } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { mount } from './index'
import { parseDocument, serialize } from './model'
const fn = vi.hoisted(() => ({ rpc: vi.fn(), select: vi.fn() }))
vi.mock('../../lib/api', () => ({ ...fn, ApiError: class extends Error {} }))
vi.mock('../../lib/native', () => ({ isTauri: false, appVersion: async () => '0.8.0' }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
const ctx = { notify: vi.fn(), openSource: vi.fn(), generate: vi.fn() }
let dispose: () => void
afterEach(() => {
  act(() => dispose())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
function start(role: string) {
  const old = parseDocument('다른 본문')
  old.story.scenes.push({ id: 'a', title: '예전 장면', body: '', memo: '', lines: [] })
  const rows = [
    { id: 20, rev_no: 2 },
    { id: 10, rev_no: 1 },
  ]
  fn.rpc.mockImplementation(async (name) => {
    switch (name) {
      case 'get_my_profile':
        return [{ id: 'me', status: 'active', role }]
      case 'get_sync_state':
        return { usage_level: 'ok' }
      case 'acquire_edit_lease':
        return { acquired: true, token: 'local' }
      case 'save_document':
        return { rev_no: 3 }
    }
  })
  fn.select
    .mockResolvedValueOnce({ min_app_version: '0.8.0' })
    .mockResolvedValueOnce([{ id: 1, title: '테스트' }])
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce({ id: 20, document_id: 1, rev_no: 2, title: '테스트', content: '최신 본문' })
    .mockResolvedValueOnce({ id: 10, document_id: 1, rev_no: 1, content: serialize(old) })
    .mockResolvedValueOnce({ min_app_version: '0.8.0' })
    .mockResolvedValueOnce(rows)
  const host = document.body.appendChild(document.createElement('div'))
  act(() => {
    dispose = mount(host, ctx)
  })
}
it('열람자는 편집 잠금을 얻지 않는다', async () => {
  start('viewer')
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(fn.rpc).not.toHaveBeenCalledWith('acquire_edit_lease', expect.anything())
})
it('이전 장면을 복원한 뒤 최신 본문과 기준 리비전으로 초안만 저장한다', async () => {
  vi.stubGlobal('confirm', () => true)
  start('editor')
  fireEvent.change(await screen.findByLabelText('팀 기획서'), { target: { value: '1' } })
  fireEvent.change(await screen.findByLabelText('시나리오 버전 복원'), { target: { value: '10' } })
  expect(await screen.findByDisplayValue('예전 장면')).toBeTruthy()
  expect(fn.rpc).not.toHaveBeenCalledWith('save_document', expect.anything())
  fireEvent.click(screen.getByText('초안 저장'))
  await waitFor(() => expect(ctx.notify).toHaveBeenCalledTimes(1))
  const save = fn.rpc.mock.calls.find((c) => c[0] === 'save_document')!
  expect(save[1]).toMatchObject({ p_id: 1, p_title: '테스트', p_base_rev_no: 2 })
  expect(parseDocument(save[1].p_content).before.trim()).toBe('최신 본문')
  expect(fn.rpc.mock.calls.some((c) => c[0].includes('publish'))).toBe(false)
})
