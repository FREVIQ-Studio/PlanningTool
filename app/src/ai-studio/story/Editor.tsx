import { useId, useState } from 'react'
import { inspect, move, statuses, type Story } from './model'

type Props = { story: Story; change: (s: Story) => void; outlineOnly?: boolean }
function buttons<T>(items: T[], i: number, set: (xs: T[]) => void) {
  return (
    <div className="fs-row">
      <button disabled={!i} onClick={() => set(move(items, i, i - 1))}>
        ↑ 위
      </button>
      <button disabled={i === items.length - 1} onClick={() => set(move(items, i, i + 1))}>
        ↓ 아래
      </button>
      <button
        onClick={() => {
          if (confirm('이 항목을 지울까요?')) set(items.filter((_, j) => i !== j))
        }}
      >
        삭제
      </button>
    </div>
  )
}
function input(label: string, value: string, set: (v: string) => void, multi = false) {
  return (
    <label>
      {label}
      {multi ? (
        <textarea value={value} onChange={(e) => set(e.target.value)} />
      ) : (
        <input maxLength={160} value={value} onChange={(e) => set(e.target.value)} />
      )}
    </label>
  )
}
function Graph({ quests }: { quests: Story['quests'] }) {
  const arrow = useId().replace(/[^a-zA-Z0-9]/g, '')
  const targets = new Set(quests.flatMap((q) => q.branches.map((b) => b.to)))
  const levels = new Map<string, number>(),
    counts: number[] = []
  const nodes = new Map(quests.map((q) => [q.id, q]))
  const queue = quests.filter((q) => !targets.has(q.id)).map((q) => ({ id: q.id, level: 0 }))
  function walk() {
    while (queue.length) {
      const { id, level } = queue.shift()!
      if (levels.has(id) || !nodes.has(id)) continue
      levels.set(id, level)
      nodes.get(id)?.branches.forEach((b) => queue.push({ id: b.to, level: level + 1 }))
    }
  }
  walk()
  for (const q of quests)
    if (!levels.has(q.id)) {
      queue.push({ id: q.id, level: 0 })
      walk()
    }
  const positions = new Map(
    quests.map((q) => {
      const l = levels.get(q.id)!
      counts[l] = (counts[l] ?? 0) + 1
      return [q.id, { x: 40 + l * 220, y: 45 + (counts[l] - 1) * 92 }]
    }),
  )
  return (
    <div className="fs-graph">
      <svg aria-label="퀘스트 전개도" width={counts.length * 220 + 20} height={Math.max(...counts) * 92 + 50}>
        <defs>
          <marker id={arrow} markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6" fill="var(--accent)" />
          </marker>
        </defs>
        {quests.flatMap((q) =>
          q.branches.map((b, i) => {
            const a = positions.get(q.id)!,
              z = positions.get(b.to)
            if (!z) return null
            const back = z.x <= a.x
            return (
              <path
                key={q.id + i}
                fill="none"
                stroke="var(--accent)"
                strokeWidth="2"
                markerEnd={'url(#' + arrow + ')'}
                d={
                  back
                    ? `M${a.x + 130} ${a.y} C${a.x + 180} ${a.y - 50},${z.x} ${z.y - 50},${z.x + 22} ${z.y}`
                    : `M${a.x + 150} ${a.y + 18} C${a.x + 190} ${a.y + 18},${z.x - 40} ${z.y + 18},${z.x} ${z.y + 18}`
                }
              >
                <title>{b.condition || '항상'}</title>
              </path>
            )
          }),
        )}
        {quests.map((q, i) => {
          const { x, y } = positions.get(q.id)!
          return (
            <g
              key={q.id}
              transform={'translate(' + x + ',' + y + ')'}
              onClick={() =>
                document.querySelector('[data-quest="' + q.id + '"]')?.scrollIntoView({ block: 'nearest' })
              }
            >
              <rect width="150" height="36" rx="8" fill="var(--surface)" stroke="var(--line-strong)" />
              <text x="10" y="23" fill="var(--text)" fontSize="13">
                {i + 1}. {q.title.slice(0, 8)}
              </text>
              <title>{q.title + ' · ' + q.requires}</title>
            </g>
          )
        })}
      </svg>
      {quests.map((q) => (
        <div key={q.id}>
          {q.branches.map((b, i) => (
            <div key={i}>
              {q.title} → {nodes.get(b.to)?.title} · {b.condition || '항상'}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
export function Editor({ story, change, outlineOnly }: Props) {
  const [tab, set] = useState(outlineOnly ? 1 : 0),
    [only, filter] = useState(false)
  const { scenes, quests, hints } = story
  const issues = inspect(story)
  const sceneSelect = (label: string, id: string, update: (value: string) => void) => (
    <label>
      {label}
      <select value={id} onChange={(e) => update(e.target.value)}>
        <option value="">연결 안 함</option>
        {scenes.map((s, i) => (
          <option key={s.id} value={s.id}>
            {i + 1}. {s.title}
          </option>
        ))}
      </select>
    </label>
  )
  function sceneList(list: Story['scenes']) {
    const keep = (v: string) => (list.some((s) => s.id === v) ? v : '')
    change({
      ...story,
      scenes: list,
      quests: quests.map((q) => ({ ...q, scene: keep(q.scene) })),
      hints: hints.map((h) => ({ ...h, setup: keep(h.setup), payoff: keep(h.payoff) })),
    })
  }
  function questList(list: Story['quests']) {
    change({
      ...story,
      quests: list.map((q) => ({
        ...q,
        branches: q.branches.filter((b) => list.some((t) => t.id === b.to)),
      })),
    })
  }
  return (
    <>
      <div className="fs-row">
        {[
          '장면 ' + scenes.length,
          '퀘스트 ' + quests.length,
          '복선 ' + hints.length,
          '점검 ' + issues.length,
        ].map((t, i) => (
          <button hidden={outlineOnly && i === 0} key={i} aria-pressed={tab === i} onClick={() => set(i)}>
            {t}
          </button>
        ))}
      </div>
      {tab === 0 && (
        <>
          {!scenes.length && <p>첫 장면을 추가하고 대사와 연출 메모를 작성하세요.</p>}
          {scenes.map((s, i) => {
            const patch = (d: Partial<typeof s>) =>
              change({ ...story, scenes: scenes.map((x) => (x === s ? { ...s, ...d } : x)) })
            return (
              <article key={s.id}>
                {input('장면 ' + (i + 1), s.title, (title) => patch({ title }))}
                {input('상황과 연출', s.body, (body) => patch({ body }), true)}
                {s.lines.map((l, j) => {
                  const line = (v: typeof l) => patch({ lines: s.lines.map((x) => (x === l ? v : x)) })
                  return (
                    <div className="fs-line" key={j}>
                      {input('화자', l.speaker, (speaker) => line({ ...l, speaker }))}
                      {input('대사', l.text, (text) => line({ ...l, text }), true)}
                      {buttons(s.lines, j, (lines) => patch({ lines }))}
                    </div>
                  )
                })}
                <button onClick={() => patch({ lines: [...s.lines, { speaker: '', text: '' }] })}>
                  ＋ 대사
                </button>
                {input('메모', s.memo, (memo) => patch({ memo }), true)}
                {buttons(scenes, i, sceneList)}
              </article>
            )
          })}
          <button
            onClick={() =>
              change({
                ...story,
                scenes: [
                  ...scenes,
                  { id: crypto.randomUUID(), title: '새 장면', body: '', memo: '', lines: [] },
                ],
              })
            }
          >
            ＋ 장면
          </button>
        </>
      )}
      {tab === 1 && (
        <>
          {quests.length ? (
            <Graph quests={quests} />
          ) : (
            <p>퀘스트를 추가하고 선택지마다 다음 퀘스트를 지정하세요.</p>
          )}
          {quests.map((q, i) => {
            const patch = (d: Partial<typeof q>) =>
              change({ ...story, quests: quests.map((x) => (x === q ? { ...q, ...d } : x)) })
            return (
              <article key={q.id} data-quest={q.id}>
                {input('퀘스트 ' + (i + 1), q.title, (title) => patch({ title }))}
                {input('선행 조건', q.requires, (requires) => patch({ requires }), true)}
                {sceneSelect('관련 장면', q.scene, (scene) => patch({ scene }))}
                {q.branches.map((b, j) => {
                  const edge = (v: typeof b) => patch({ branches: q.branches.map((x) => (x === b ? v : x)) })
                  return (
                    <div className="fs-line" key={j}>
                      {input('분기 조건', b.condition, (condition) => edge({ ...b, condition }), true)}
                      <label>
                        다음 퀘스트
                        <select value={b.to} onChange={(e) => edge({ ...b, to: e.target.value })}>
                          {quests.map((t, k) => (
                            <option value={t.id} key={t.id}>
                              {k + 1}. {t.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button onClick={() => patch({ branches: q.branches.filter((x) => x !== b) })}>
                        연결 끊기
                      </button>
                    </div>
                  )
                })}
                <button
                  disabled={quests.length < 2}
                  onClick={() =>
                    patch({
                      branches: [...q.branches, { condition: '', to: quests[(i + 1) % quests.length].id }],
                    })
                  }
                >
                  ＋ 분기
                </button>
                {buttons(quests, i, questList)}
              </article>
            )
          })}
          <button
            disabled={quests.length >= 500}
            onClick={() =>
              change({
                ...story,
                quests: [
                  ...quests,
                  { id: crypto.randomUUID(), title: '새 퀘스트', requires: '', branches: [], scene: '' },
                ],
              })
            }
          >
            ＋ 퀘스트
          </button>
        </>
      )}
      {tab === 2 && (
        <>
          <button aria-pressed={only} onClick={() => filter(!only)}>
            회수 완료 숨기기
          </button>
          {!hints.length && <p>장면에서 제시한 단서와 회수 계획을 연결하세요.</p>}
          {hints.map((h, i) => {
            if (only && h.status === '회수') return null
            const patch = (d: Partial<typeof h>) =>
              change({ ...story, hints: hints.map((x) => (x === h ? { ...h, ...d } : x)) })
            return (
              <article key={h.id}>
                {input('복선', h.title, (title) => patch({ title }))}
                <label>
                  상태
                  <select
                    value={h.status}
                    onChange={(e) => patch({ status: e.target.value as typeof h.status })}
                  >
                    {statuses.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                {sceneSelect('등록 장면', h.setup, (setup) => patch({ setup }))}
                {sceneSelect('회수 장면', h.payoff, (payoff) => patch({ payoff }))}
                {input('단서와 회수 내용', h.memo, (memo) => patch({ memo }), true)}
                {buttons(hints, i, (hints) => change({ ...story, hints }))}
              </article>
            )
          })}
          <button
            onClick={() =>
              change({
                ...story,
                hints: [
                  ...hints,
                  {
                    id: crypto.randomUUID(),
                    title: '새 복선',
                    memo: '',
                    status: '등록',
                    setup: '',
                    payoff: '',
                  },
                ],
              })
            }
          >
            ＋ 복선
          </button>
        </>
      )}
      {tab === 3 &&
        (issues.length ? (
          <ul>
            {issues.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        ) : (
          <p>고립·순환이나 남은 복선이 없습니다.</p>
        ))}
    </>
  )
}
