import { useChatEditor } from '../ai-studio/core/documents';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router';
import {
  PanelLeft,
  PanelRight,
  Expand,
  Shrink,
  ChevronUp,
  ChevronDown,
  Plus,
  Feather,
  PenLine,
} from 'lucide-react';
import type { DocumentRow, Revision } from '../lib/types';
import { useUnsavedGuard } from '../lib/unsaved';
import { useDocEditLease } from '../lib/editLease';
import { rpc, type ApiError } from '../lib/api';
import { useRefresh } from '../lib/queries';
import { emitAppEvent } from '../lib/events';
import { manuscriptKey } from '../lib/drafts';
import { usePublishConfirm } from '../components/PublishConfirm';
import { move } from '../ai-studio/story/model';
import { type Book, type Scene, type Evidence, newChapter, newScene, validated, decodeBook } from './model';
import Tools from './Tools';
import './writer.css';

type Props = { doc: DocumentRow; head: Revision; uid: string; initial: Book };
type Draft = { base: number; title: string; book: Book; scene: string };
function recover(key: string): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(key) || 'null');
    if (d && typeof d.title === 'string' && Number.isInteger(d.base)) {
      const book = decodeBook(d.content);
      if (book) return { ...d, book };
    }
  } catch {}
  return null;
}

function Page({
  scene,
  update,
  select,
  fields,
  locked,
  last,
}: {
  scene: Scene;
  update: (body: string) => void;
  select: () => void;
  fields: RefObject<Map<string, HTMLTextAreaElement>>;
  locked: boolean;
  last: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current!;
    fields.current.set(scene.id, el);
    let width = 0;
    function resize() {
      width = el.clientWidth;
      el.style.height = '0px';
      el.style.height = el.scrollHeight + 2 + 'px';
    }
    resize();
    const observer = new ResizeObserver(() => {
      if (width !== el.clientWidth) resize();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      fields.current.delete(scene.id);
    };
  }, [scene.id, fields]);
  useLayoutEffect(() => {
    const el = field.current!;
    const parent = el.closest('.sw-paper')!;
    const top = parent.scrollTop;
    el.style.height = '0px';
    el.style.height = el.scrollHeight + 2 + 'px';
    parent.scrollTop = top;
  }, [scene.body]);
  return (
    <textarea
      className="sw-body"
      ref={field}
      rows={last ? 10 : 2}
      aria-label={scene.title + ' 원고'}
      value={scene.body}
      readOnly={locked}
      onChange={(e) => update(e.currentTarget.value)}
      onFocus={select}
      placeholder="이야기를 시작하세요…"
    />
  );
}
function Row({
  name,
  active,
  open,
  rename,
  reorder,
  index,
  size,
  locked,
}: {
  name: string;
  active: boolean;
  open: () => void;
  rename: (value: string) => void;
  reorder: (to: number) => void;
  index: number;
  size: number;
  locked: boolean;
}) {
  const [editing, set] = useState(false);
  return (
    <div className={'sw-row ' + (active ? 'current' : '')}>
      {editing ? (
        <input
          autoFocus
          aria-label="이름 변경"
          maxLength={160}
          defaultValue={name}
          onFocus={(e) => e.target.select()}
          onBlur={(e) => {
            if (e.target.value.trim() && !locked) rename(e.target.value.trim());
            set(false);
          }}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') set(false);
          }}
        />
      ) : (
        <button className="sw-jump" title={name} onClick={open} onDoubleClick={() => !locked && set(true)}>
          {name}
        </button>
      )}
      {!locked && !editing && (
        <span>
          <button title="이름 변경" onClick={() => set(true)}>
            <PenLine />
          </button>
          {size > 1 && (
            <>
              <button title="위로" disabled={!index} onClick={() => reorder(index - 1)}>
                <ChevronUp />
              </button>
              <button title="아래로" disabled={index === size - 1} onClick={() => reorder(index + 1)}>
                <ChevronDown />
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}

export default function Writer({ doc, head, uid, initial }: Props) {
  const key = manuscriptKey(uid, doc.id);
  const [offer, setOffer] = useState(() => recover(key));
  const [orig, saved] = useState({ base: head.rev_no, title: head.title, book: initial });
  const [title, setTitle] = useState(head.title);
  const [book, setBook] = useState(initial);
  const [active, select] = useState(initial.chapters[0].scenes[0].id);
  const [focus, focusMode] = useState(false);
  const [left, binder] = useState(window.innerWidth >= 1000);
  const [right, tools] = useState(window.innerWidth >= 760);
  const [busy, saving] = useState(false);
  const [published, finish] = useState(false);
  const [conflict, stale] = useState(false);
  const [status, notice] = useState('');
  const [local, backup] = useState('');
  const { held, lease, retry, verify } = useDocEditLease(doc.id, true);
  const confirmPublish = usePublishConfirm();
  const refresh = useRefresh();
  const navigate = useNavigate();
  const review = '/docs/' + doc.id + '?view=review';
  const dirty = book !== orig.book || title !== orig.title;
  const changed = conflict || head.rev_no > orig.base || doc.head_rev_no > orig.base;
  const locked = !held || !!offer || busy || changed;
  const chapter = book.chapters.find((c) => c.scenes.some((s) => s.id === active)) || book.chapters[0];
  const scene = chapter.scenes.find((s) => s.id === active) || chapter.scenes[0];
  const fields = useRef(new Map<string, HTMLTextAreaElement>());
  const pending = useRef<Evidence | null>({ scene: scene.id, text: '', offset: 0 });
  const composing = useRef(false);
  const [tick, force] = useState(0);
  useChatEditor({
    id: doc.id, verify,
    snapshot: () => locked || composing.current || doc.deleted_at ? null :
      { id: doc.id, base: orig.base, title, content: validated(book) },
    saved: (next, change, previous) => {
      const updated = decodeBook(next.content);
      if (!updated || !change.scene) return;
      if (orig.base !== previous.base || title !== previous.title || validated(book) !== previous.content) {
        stale(true);
        notice('저장 중 편집한 글을 보존했습니다. 팀 초안과 비교하세요.');
        return;
      }
      draft.current = null;
      clearDraft();
      setBook(updated);
      setTitle(next.title);
      saved({ base: next.base, title:next.title, book: updated });
      jump(change.scene, { scene: change.scene, offset: change.offset, text: change.changes.at(-1)?.after ?? "" });
      notice('AI가 수정해 팀 초안에 저장했습니다.');
      refresh(['document', 'revision']);
    },
  });
  function jump(id: string, ref?: Evidence) {
    pending.current = ref || { scene: id, text: '', offset: 0 };
    select(id);
    force((n) => n + 1);
    if (window.innerWidth < 1000) {
      tools(false);
      binder(false);
    }
  }
  useLayoutEffect(() => {
    const p = pending.current;
    if (!p || lease.status === 'pending' || offer) return;
    const field = fields.current.get(p.scene);
    if (!field) return;
    pending.current = null;
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: 'start' });
    field.setSelectionRange(p.offset, p.offset + p.text.length);
    if (p.offset) {
      const mirror = field.cloneNode(false) as HTMLTextAreaElement;
      mirror.style.cssText =
        'position:absolute;visibility:hidden;height:0;min-height:0;width:' + field.offsetWidth + 'px';
      mirror.rows = 1;
      mirror.value = field.value.slice(0, p.offset);
      field.after(mirror);
      const paper = field.closest('.sw-paper')!;
      paper.scrollTop += Math.max(0, mirror.scrollHeight - paper.clientHeight / 3);
      mirror.remove();
    }
  }, [tick, lease.status, offer]);
  const draft = useRef<(() => boolean) | null>(null);
  useLayoutEffect(() => {
    draft.current =
      dirty && !offer
        ? () => {
            try {
              localStorage.setItem(
                key,
                JSON.stringify({ title, content: validated(book), base: orig.base, scene: active, at: Date.now() }),
              );
              return true;
            } catch {
              return false;
            }
          }
        : null;
  }, [key, dirty, offer, title, book, orig, active]);
  useEffect(() => {
    if (!draft.current) return;
    backup('임시저장 중');
    const timer = setTimeout(
      () => backup(draft.current?.() ? '이 PC에 임시저장됨' : '임시저장 실패 · 용량 확인'),
      450,
    );
    return () => clearTimeout(timer);
  }, [book, title, dirty, active]);
  useLayoutEffect(() => {
    const flush = () => {
      draft.current?.();
    };
    const warn = (e: BeforeUnloadEvent) => {
      if (draft.current && !draft.current()) {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('pagehide', flush);
    window.addEventListener('blur', flush);
    return () => {
      flush();
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('blur', flush);
    };
  }, []);
  useUnsavedGuard(dirty, '시나리오 원고');
  const blocker = useBlocker(dirty || busy);
  useEffect(() => {
    if (published && !busy && !dirty) navigate(review);
  }, [published, busy, dirty, navigate, review]);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (
      !busy &&
      draft.current?.() &&
      window.confirm('이 PC에 임시저장했습니다. 팀에 저장하지 않고 나갈까요?')
    )
      blocker.proceed();
    else blocker.reset();
  }, [blocker, busy]);
  function clearDraft() {
    try {
      localStorage.removeItem(key);
    } catch {}
  }
  function restore(d: Draft) {
    setTitle(d.title);
    setBook(d.book);
    stale(d.base !== orig.base);
    saved({ ...orig, base: d.base });
    jump(
      d.book.chapters.flatMap((c) => c.scenes).find((s) => s.id === d.scene)?.id ||
        d.book.chapters[0].scenes[0].id,
    );
    setOffer(null);
  }
  async function save(publish = false) {
    if (locked || composing.current || !title.trim()) return;
    saving(true);
    notice('');
    let rev = orig.base;
    try {
      if (dirty) {
        const content = validated(book);
        const result = await rpc<{ rev_no: number; unchanged: boolean }>('save_document', {
          p_id: doc.id,
          p_base_rev_no: orig.base,
          p_title: title,
          p_content: content,
          p_change_note: null,
        });
        rev = result.rev_no;
        draft.current = null;
        clearDraft();
        saved({ base: rev, title, book });
        if (!result.unchanged) emitAppEvent({ type: 'doc:saved', docId: doc.id, revNo: rev });
        refresh(['document', 'revision']);
      }
      if (
        publish &&
        (await confirmPublish({
          docId: doc.id,
          revNo: rev,
          nextVersion: (doc.latest_version_no ?? 0) + 1,
          ai: rev === head.rev_no && !!head.ai_delegator,
        }))
      )
        finish(true);
    } catch (e) {
      if ((e as ApiError).code === 'PT409') {
        stale(true);
        refresh(['document', 'revision']);
      } else notice(e instanceof Error ? e.message : '저장 실패 · 다시 시도하세요.');
    } finally {
      saving(false);
    }
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing) return;
      if (e.key === 'Escape') focusMode(false);
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
        e.preventDefault();
        void save();
      }
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  function update(next: Book) {
    if (!locked) {
      setBook(next);
      notice('');
    }
  }
  function scenes(list: Scene[]) {
    update({ ...book, chapters: book.chapters.map((c) => (c === chapter ? { ...c, scenes: list } : c)) });
  }
  function addChapter() {
    const c = newChapter(book.chapters.length + 1);
    update({ ...book, chapters: [...book.chapters, c] });
    jump(c.scenes[0].id);
  }
  function addScene() {
    const s = newScene(chapter.scenes.length + 1);
    scenes([...chapter.scenes, s]);
    jump(s.id);
  }
  return (
    <section
      className={'sw-writer' + (focus ? ' sw-focus' : '')}
      onCompositionStart={() => (composing.current = true)}
      onCompositionEnd={() => (composing.current = false)}
    >
      <div className="sw-bar">
        <button
          title="바인더"
          aria-pressed={left && !focus}
          onClick={() => {
            focusMode(false);
            binder(!left);
            if (innerWidth < 1000) tools(false);
          }}
        >
          <PanelLeft />
        </button>
        <input
          className="sw-title"
          aria-label="기획서 제목"
          maxLength={200}
          readOnly={locked}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <small role="status">
          {busy ? '저장 중' : dirty ? local + ' · 팀 미저장' : '팀 저장됨 · r' + orig.base}
        </small>
        {!focus && (
          <>
            <Link to={review}>검토 · 이력</Link>
            <button
              disabled={locked || !title.trim() || (!dirty && doc.publish_state === 'published')}
              onClick={() => save(true)}
            >
              확정
            </button>
          </>
        )}
        <button className="sw-save" disabled={locked || !dirty || !title.trim()} onClick={() => save()}>
          팀 저장
        </button>
        <button title="집중 모드" onClick={() => focusMode(!focus)}>
          {focus ? <Shrink /> : <Expand />}
        </button>
        <button
          title="집필 도구"
          aria-pressed={right && !focus}
          onClick={() => {
            focusMode(false);
            tools(!right);
            if (innerWidth < 1000) binder(false);
          }}
        >
          <PanelRight />
        </button>
      </div>
      {offer && (
        <div className="sw-alert">
          {offer.base === orig.base
            ? '이 PC에 임시 원고가 있습니다.'
            : '이전 버전의 임시 원고가 있습니다. 읽기 전용으로 확인하세요.'}
          <button disabled={!held} onClick={() => restore(offer)}>
            임시 원고 복원
          </button>
          <button
            disabled={!held}
            onClick={() => {
              if (confirm('임시 원고와 메모를 지울까요?')) {
                clearDraft();
                setOffer(null);
              }
            }}
          >
            임시본 삭제
          </button>
        </div>
      )}
      {changed && (
        <div className="sw-alert">
          새 리비전과 충돌하여 읽기 전용입니다. 필요한 원고를 복사한 뒤 검토 · 이력에서 최신본을 확인하세요.
        </div>
      )}
      {!held && (
        <div className="sw-alert">
          {lease.status === 'pending' ? '편집 권한 확인 중' : '편집 잠금을 얻지 못해 읽기 전용입니다.'}
          <button onClick={retry}>다시 확인</button>
        </div>
      )}
      {status && <div className="sw-alert">{status}</div>}
      <div className="sw-desk">
        {left && !focus && (
          <aside className="sw-binder">
            <h3>
              <Feather />
              바인더{' '}
              <button disabled={locked} onClick={addChapter}>
                <Plus />
                회차
              </button>
            </h3>
            {book.chapters.map((c, i) => (
              <div key={c.id}>
                <Row
                  name={c.title}
                  active={chapter === c}
                  locked={locked}
                  open={() => jump(c.scenes[0].id)}
                  rename={(title) =>
                    update({ ...book, chapters: book.chapters.map((x) => (x === c ? { ...c, title } : x)) })
                  }
                  index={i}
                  size={book.chapters.length}
                  reorder={(to) => update({ ...book, chapters: move(book.chapters, i, to) })}
                />
                {chapter === c && (
                  <div className="sw-scenes">
                    {c.scenes.map((s, j) => (
                      <Row
                        key={s.id}
                        name={s.title}
                        active={scene === s}
                        locked={locked}
                        open={() => jump(s.id)}
                        rename={(title) => scenes(c.scenes.map((x) => (x === s ? { ...x, title } : x)))}
                        index={j}
                        size={c.scenes.length}
                        reorder={(to) => scenes(move(c.scenes, j, to))}
                      />
                    ))}
                    <button disabled={locked} onClick={addScene}>
                      <Plus />
                      장면 추가
                    </button>
                  </div>
                )}
              </div>
            ))}
          </aside>
        )}
        <div className="sw-center">
          <div className="sw-paper">
            <article>
              <small>
                시나리오　{book.chapters.indexOf(chapter) + 1} / {book.chapters.length}
              </small>
              <h1>{chapter.title}</h1>
              {chapter.scenes.map((s, i) => (
                <div key={s.id}>
                  {(i > 0 || s.title !== '장면 1') && <div className="sw-divider">{s.title}</div>}
                  <Page
                    scene={s}
                    fields={fields}
                    last={i === chapter.scenes.length - 1}
                    locked={locked}
                    select={() => select(s.id)}
                    update={(body) => scenes(chapter.scenes.map((x) => (x === s ? { ...x, body } : x)))}
                  />
                </div>
              ))}
            </article>
          </div>
          <div className="sw-count">
            {scene.title}　·　이번 회차{' '}
            {chapter.scenes.reduce((n, s) => n + s.body.length, 0).toLocaleString()}자　 /　전체{' '}
            {book.chapters
              .reduce((n, c) => n + c.scenes.reduce((v, s) => v + s.body.length, 0), 0)
              .toLocaleString()}
            자
          </div>
        </div>
        {!focus && right && (
          <Tools
            target={{ id: doc.id, base: orig.base, title, scene: scene.id }}
            {...{ book, chapter, scene, update, locked, dirty }}
            jump={(ref) => jump(ref.scene, ref)}
          />
        )}
      </div>
    </section>
  );
}
