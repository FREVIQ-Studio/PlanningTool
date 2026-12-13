import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { useUnsavedGuard } from '../../lib/unsaved'
import { useDocEditLease } from '../../lib/editLease'
import type { Revision, RevisionListRow } from '../../lib/types'
import { ApiError } from '../../lib/api'
import { list, load, revisions, save, upload, writer } from './data'
import { parseDocument, serialize } from './model'
import { Editor } from './Editor'
import { Media } from './MediaPanel'
import type { StudioContext } from './media'
import './story.css'
import {scenarioMarker} from '../../scenario/model'
export type { StudioContext } from './media'

function Studio({ ctx }: { ctx: StudioContext }) {
  const [data, set] = useState<Awaited<ReturnType<typeof list>>>(),
    [error, fail] = useState(false),
    [attempt, retry] = useState(0)
  const [id, choose] = useState(0),
    [dirty, mark] = useState(false),
    [mediaDirty, markMedia] = useState(false),
    [busy, lock] = useState(false)
  useEffect(() => {
    let active = true
    if (ctx.canEdit === false) {
      fail(true)
      return
    }
    list()
      .then((x) => {
        if (active) set(x)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [attempt, ctx])
  const unsaved = dirty || mediaDirty
  useUnsavedGuard(unsaved, 'AI 스튜디오 · DOC-' + id)
  useEffect(() => {
    ctx.reportDirty?.(unsaved)
    return () => ctx.reportDirty?.(false)
  }, [ctx, unsaved])
  return (
    <div className="folio-story">
      <h2>집필 스튜디오</h2>
      {error ? (
        <p role="alert">
          서버 연결, 편집 권한 및 앱 버전을 확인하세요.{' '}
          <button
            onClick={() => {
              fail(false)
              retry(attempt + 1)
            }}
          >
            다시 시도
          </button>
        </p>
      ) : !data ? (
        <p>기획서 확인 중…</p>
      ) : !data.docs.length ? (
        <p>기획서 메뉴에서 마크다운 문서를 먼저 만들어 주세요.</p>
      ) : (
        <>
          <label>
            팀 기획서
            <select
              disabled={busy}
              value={id}
              onChange={(e) => {
                if (unsaved && !confirm('저장하지 않은 변경을 버리고 이동할까요?')) return
                mark(false)
                markMedia(false)
                choose(Number(e.target.value))
              }}
            >
              <option value="0">편집할 기획서 선택</option>
              {data.docs.map((d) => (
                <option key={d.id} value={d.id}>
                  DOC-{d.id} · {d.title}
                </option>
              ))}
            </select>
          </label>
          {id > 0 && (
            <Workspace
              key={id}
              {...{ ctx, id, uid: data.uid, dirty, mark, lock, busy, markMedia, unsaved }}
            />
          )}
        </>
      )}
    </div>
  )
}
function Workspace({
  ctx,
  id,
  uid,
  dirty,
  mark,
  lock,
  busy,
  markMedia,
  unsaved,
}: {
  ctx: StudioContext
  id: number
  uid: string
  dirty: boolean
  mark: (x: boolean) => void
  lock: (x: boolean) => void
  busy: boolean
  markMedia: (dirty: boolean) => void
  unsaved: boolean
}) {
  const [base, setBase] = useState<Revision>(),
    [doc, setDoc] = useState<ReturnType<typeof parseDocument>>()
  const { held, lease, retry } = useDocEditLease(id, !!base && !base.content.startsWith(scenarioMarker), 'studio')
  const [pending, stage] = useState<File[]>([])
  const uploaded = useRef(new WeakMap<File, string>())
  const [history, setHistory] = useState<RevisionListRow[]>([]),
    [message, say] = useState(''),
    [attempt, refresh] = useState(0)
  useEffect(() => {
    let active = true
    async function open() {
      const rows = await revisions(id)
      const rev = await load(id, rows[0].id)
      if (!active) return
      const parsed = rev.content.startsWith(scenarioMarker) ? undefined : parseDocument(rev.content)
      setHistory(rows)
      setBase(rev)
      setDoc(parsed)
      mark(false)
      say('')
    }
    open().catch(() => {
      if (active) say('기획서나 시나리오 구역을 읽지 못했습니다. 원문과 접근 권한을 확인하세요.')
    })
    return () => {
      active = false
    }
  }, [id, attempt, mark])
  function reload() {
    if (!unsaved || confirm('편집 내용을 버리고 최신본을 열까요?')) {
      stage([])
      markMedia(false)
      mark(false)
      setDoc(undefined)
      setBase(undefined)
      refresh(attempt + 1)
    }
  }
  async function restore(rev: number) {
    if (
      !doc ||
      !rev ||
      !confirm('이 리비전의 장면·퀘스트·복선으로 편집 영역을 교체할까요? 일반 본문은 유지됩니다.')
    )
      return
    lock(true)
    try {
      const old = parseDocument((await load(id, rev)).content)
      if (!old.existing) {
        say('선택한 리비전에 시나리오가 없습니다.')
        return
      }
      setDoc({ ...doc, story: old.story })
      mark(true)
      say('복원 내용을 검토한 뒤 저장하세요.')
    } catch {
      say('이전 리비전을 읽을 수 없습니다.')
    } finally {
      lock(false)
    }
  }
  function insert(text: string) {
    setDoc((prev) => prev && { ...prev, after: prev.after + '\n\n' + text })
    mark(true)
    say('본문 끝에 삽입했습니다. 저장하면 팀 문서에 반영됩니다.')
  }
  async function submit() {
    if (!base || !doc || !held) return
    let content: string
    try {
      content = serialize(doc)
      if (pending.length) serialize({ ...doc, after: doc.after + ' '.repeat(96 * pending.length) })
    } catch {
      say('문서 크기(1MB), 구역 표시 또는 입력 형식을 확인하세요.')
      return
    }
    if (
      !confirm(
        'DOC-' +
          id +
          ' r' +
          base.rev_no +
          ' 기준으로 팀 초안을 저장할까요? 확정은 기획서에서 따로 진행합니다.' +
          (pending.length
            ? '\n선택한 그림 ' +
              pending.length +
              '장도 팀에 업로드합니다. 저장 실패 시 첨부가 남을 수 있습니다.'
            : ''),
      )
    )
      return
    lock(true)
    try {
      if (ctx.canEdit === false) throw Error()
      if (pending.length) {
        if ((await revisions(id))[0]?.rev_no !== base.rev_no) {
          say('최신 리비전이 변경되어 첨부를 중지했습니다. 원고를 보관하고 최신본을 확인하세요.')
          return
        }
        let after = doc.after
        for (const file of pending) {
          const link = uploaded.current.get(file) ?? (await upload(uid, id, file))
          uploaded.current.set(file, link)
          after += '\n\n' + link
        }
        content = serialize({ ...doc, after })
      }
      const rev = await save(uid, base, content)
      stage([])
      setBase({ ...base, rev_no: rev, content })
      setDoc(parseDocument(content))
      mark(false)
      say('저장됨 · r' + rev)
      ctx.notify('DOC-' + id + ' 초안 저장됨 · r' + rev)
      setHistory(await revisions(id).catch(() => history))
    } catch (e) {
      say(
        e instanceof ApiError && e.code === 'PT409'
          ? '다른 사람이 먼저 저장했습니다. 편집 내용을 복사한 후 최신본을 여세요.'
          : '저장 실패 · 권한과 연결을 확인하세요. 편집 내용은 이 창에 남아 있습니다.',
      )
    } finally {
      lock(false)
    }
  }
  if(base?.content.startsWith(scenarioMarker))return <a href={'#/docs/'+id+'/edit'}>시나리오 집필 열기</a>
  return (
    <>
      <div className="fs-row">
        <button disabled={busy} onClick={reload}>
          최신본 열기
        </button>
        <button disabled={busy} onClick={() => ctx.openSource({ docId: String(id) })}>
          원문 보기
        </button>
      </div>
      {!held && (
        <p>
          편집 잠금 {lease.status === 'pending' ? '요청 중…' : (lease.holderName ?? '확인 필요')}{' '}
          <button onClick={retry}>다시 요청</button>
        </p>
      )}
      <p role="status">{message}</p>
      {base && doc && (
        <>
          <div className="fs-row fs-save">
            <b>
              r{base.rev_no} {dirty ? '· 미저장' : ''}
            </b>
            <button disabled={!held || busy || !dirty} onClick={submit}>
              초안 저장
            </button>
            <select
              aria-label="시나리오 버전 복원"
              disabled={busy || !held}
              value=""
              onChange={(e) => void restore(Number(e.target.value))}
            >
              <option value="">시나리오 복원…</option>
              {history.map((r) => (
                <option key={r.id} value={r.id}>
                  r{r.rev_no} {r.version_no ? ' · v' + r.version_no : ''} · {r.created_by_name}
                </option>
              ))}
            </select>
          </div>
          <p>시나리오 구역은 이곳에서 편집하세요. 창을 닫기 전에 저장하세요.</p>
          <fieldset disabled={!held || busy}>
            <Editor
              story={doc.story}
              change={(story) => {
                setDoc({ ...doc, story })
                mark(true)
                say('')
              }}
            />
            <details>
              <summary>기획서 본문과 삽입 내용</summary>
              <pre>{doc.before}</pre>
              <label>
                시나리오 뒤 본문
                <textarea
                  rows={8}
                  value={doc.after}
                  onChange={(e) => {
                    setDoc({ ...doc, after: e.target.value })
                    mark(true)
                  }}
                />
              </label>
            </details>
            {held && (
              <div>
                {pending.map((file, i) => (
                  <p key={i}>
                    저장 대기 · {file.name} ({Math.ceil(file.size / 1024)} KB)
                    <button onClick={() => stage((files) => files.filter((f) => f !== file))}>
                      첨부 취소
                    </button>
                  </p>
                ))}
                <Media
                  ctx={ctx}
                  insert={insert}
                  onDirty={markMedia}
                  verify={async () => {
                    if (ctx.canEdit === false || (await writer()) !== uid) throw Error()
                  }}
                  attach={async (file) => {
                    if (pending.length >= 4) throw Error('한 번에 그림 4장까지 첨부할 수 있습니다.')
                    stage((files) => [...files, file])
                    mark(true)
                    say('그림은 초안 저장 시 본문 끝에 추가됩니다. 한 번에 4장까지 가능합니다.')
                  }}
                />
              </div>
            )}
          </fieldset>
        </>
      )}
    </>
  )
}
export function mount(host: HTMLElement, ctx: StudioContext) {
  const root = createRoot(host)
  root.render(<Studio ctx={ctx} />)
  return () => root.unmount()
}
