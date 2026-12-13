import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { mount } from './index'
import { unsavedEdits } from '../../lib/unsaved'

const data = vi.hoisted(() => ({
  list: async () => ({ uid: 'fixture', docs: [{ id: 3, title: '가상 문서' }] }),
  revisions: vi.fn(async () => [{ id: 92, rev_no: 5 }]),
  load: async () => ({ document_id: 3, rev_no: 5, title: '가상 문서', content: '원문' }),
  upload: vi.fn(async () => '![그림](att:42)'),
  save: vi.fn(async () => 6),
  writer: async () => 'fixture',
}))
vi.mock('./data', () => data)
vi.mock('../../lib/api', () => ({ ApiError: class extends Error {} }))
vi.mock('../../lib/editLease', () => ({ useDocEditLease: () => ({ held: true }) }))
vi.mock('./MediaPanel', () => ({
  Media: ({ attach }: { attach: (file: File) => void }) => (
    <button onClick={() => attach(new File(['fixture'], 'sample.png'))}>그림 선택</button>
  ),
}))
let cleanup: () => void
afterEach(() => {
  act(() => cleanup())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
it('only uploads on draft save, checks stale bases and reuses uploads after a failed save', async () => {
  const confirm = vi.fn(() => true)
  vi.stubGlobal('confirm', confirm)
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => {
    cleanup = mount(host, { generate: vi.fn(), openSource: vi.fn(), notify: vi.fn() })
  })
  fireEvent.change(screen.getByLabelText('팀 기획서'), { target: { value: '3' } })
  fireEvent.click(await screen.findByText('그림 선택'))
  expect(unsavedEdits()).toContain('AI 스튜디오 · DOC-3')
  fireEvent.click(screen.getByText('첨부 취소'))
  fireEvent.click(screen.getByText('그림 선택'))
  confirm.mockReturnValueOnce(false)
  const submit = () => fireEvent.click(screen.getByText('초안 저장'))
  submit()
  expect(data.upload).not.toHaveBeenCalled()
  data.revisions.mockResolvedValueOnce([{ id: 93, rev_no: 6 }])
  submit()
  await screen.findByText(/첨부를 중지/)
  expect(data.upload).not.toHaveBeenCalled()
  data.save.mockRejectedValueOnce(Error('simulated'))
  submit()
  await screen.findByText(/저장 실패/)
  expect(data.upload).toHaveBeenCalledTimes(1)
  submit()
  await waitFor(() => expect(unsavedEdits()).toHaveLength(0))
  expect(data.upload).toHaveBeenCalledTimes(1)
  expect(data.save).toHaveBeenLastCalledWith(
    'fixture',
    expect.objectContaining({ rev_no: 5 }),
    '원문\n\n![그림](att:42)',
  )
})
