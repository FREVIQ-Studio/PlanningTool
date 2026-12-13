import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { useAuth } from '../../auth/AuthProvider';
import { onAppEvent } from '../../lib/events';
import { head } from './documents';
import {
  companies,
  models,
  newChat,
  notify,
  clearChats,
  getView,
  subscribe,
  locationDoc,
  send,
  stop,
  undo,
  isCompany,
  revoke,
  consented,
  restore,
  forget,
  type Company,
} from './chat';
import './conversations.css';

function Markdown({ text }: { text: string }) {
  const html = DOMPurify.sanitize(marked.parse(text, { async: false }), {
    ALLOWED_TAGS: [
      'p',
      'strong',
      'em',
      'ul',
      'ol',
      'li',
      'code',
      'pre',
      'blockquote',
      'br',
      'h1',
      'h2',
      'h3',
      'h4',
      'hr',
      'table',
      'tr',
      'td',
      'th',
      'thead',
      'tbody',
      'del',
    ],
    ALLOWED_ATTR: [],
    ALLOW_DATA_ATTR: false,
  });
  return <div className="ais-reply" dangerouslySetInnerHTML={{ __html: html }} />;
}
export function Conversations({ refresh }: { refresh?: () => void }) {
  const { profile, canEdit } = useAuth();
  const uid = profile?.id ?? '';
  const path = useLocation().pathname;
  const { threads, current: t, open, source } = useSyncExternalStore(subscribe, getView);
  const doc = Number(path.match(/^\/docs\/(\d+)(?:\/|$)/)?.[1]) || source;
  const published = Number(path.match(/^\/docs\/\d+\/v\/(\d+)/)?.[1]) || undefined;
  const [title, show] = useState('');
  const [canvas, setCanvas] = useState(false);
  const [deleting, setDeleting] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const selected = localStorage.getItem('folio.studio.1.' + uid + '.provider') ?? '';
  const p = t?.provider ?? (isCompany(selected) ? selected : 'claude');
  useLayoutEffect(() => {
    locationDoc(doc);
    return () => locationDoc();
  }, [doc]);
  useLayoutEffect(() => {
    let active = true;
    if (uid)
      void restore(uid, () => active).catch(() => {
        if (active) show('이 PC에서 대화를 불러오지 못했습니다.');
      });
    return () => {
      active = false;
      clearChats();
    };
  }, [uid]);
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key && !e.key.startsWith('folio.chat.share.')) return;
      for (const k of Object.keys(companies) as Company[]) if (!consented(uid, k)) revoke(uid, k);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [uid]);
  useEffect(
    () =>
      onAppEvent('doc:saved', ({ docId }) => {
        refresh?.();
        if (docId === doc)
          void head(docId).then(
            (d) => {
              if (getView().current === t) show(d.title);
            },
            () => {},
          );
      }),
    [refresh, doc, t],
  );
  useEffect(() => {
    let dead = false;
    show('');
    setCanvas(false);
    if (open && doc)
      void head(doc).then(
        (d) => {
          if (!dead) {
            show(d.title);
            setCanvas(d.kind === 'canvas');
          }
        },
        () => {
          if (!dead) show('읽기 권한 확인 필요');
        },
      );
    return () => {
      dead = true;
    };
  }, [doc, open]);
  const last = t?.messages.at(-1);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [last?.text, t?.work, t?.key]);
  if (
    !uid ||
    profile?.role === 'ai_drafter' ||
    import.meta.env.VITE_APP_LOCAL_AI === '1' ||
    import.meta.env.MODE === 'studio-trial'
  )
    return null;
  if (t && t.uid !== uid) return null;
  if (!open || !t)
    return threads.length || doc || path.startsWith('/studio') ? (
      <button className="ais-chat-launch" onClick={() => (t ? notify({ open: true }) : newChat(uid, p))}>
        ✦ AI 채팅{threads.some((a) => a.work) ? ' · 작성 중' : ''}
      </button>
    ) : null;
  const create = (provider: Company, model = '') => newChat(uid, provider, model);
  return (
    <aside className="ais-chat" aria-label="AI 채팅">
      <header>
        <strong>✦ AI 채팅</strong>
        <button onClick={() => create(p, t.model)}>＋ 새 대화</button>
        <button aria-label="채팅 접기" onClick={() => notify({ open: false })}>
          접기
        </button>
      </header>
      <div className="ais-picks">
        <select
          aria-label="채팅 AI"
          value={p}
          disabled={!!t.pending}
          onChange={(e) => create(e.target.value as Company)}
        >
          {Object.entries(companies).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          aria-label="모델"
          value={t.model}
          disabled={!!t.job}
          onChange={(e) => {
            t.model = e.target.value;
            notify();
          }}
        >
          {p !== 'gemini' && <option value="">기본 모델</option>}
          {models[p].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </div>
      <select
        aria-label="지난 대화"
        value={t.key}
        onChange={(e) => notify({ current: threads.find((x) => x.key === e.target.value) })}
      >
        {threads.map((x) => (
          <option key={x.key} value={x.key}>
            {x.work ? '● ' : ''}
            {companies[x.provider]} · {x.messages[0]?.text.slice(0, 34) || '새 대화'}
          </option>
        ))}
      </select>
      <div className="ais-picks">
        {canEdit && !canvas && !published ? (
          <select
            aria-label="수정 방식"
            value={t.readOnly ? 'read' : 'edit'}
            disabled={!!t.job}
            onChange={(e) => {
              t.readOnly = e.target.value === 'read';
              notify();
            }}
          >
            <option value="edit">바로 수정</option>
            <option value="read">읽기만</option>
          </select>
        ) : (
          <span>읽기만</span>
        )}
        <button disabled={!!t.job} onClick={() => setDeleting(t.key)}>
          대화 지우기
        </button>
      </div>
      <div className="ais-context">
        {doc ? 'DOC-' + doc + ' · ' + title : '팀 기획서 전체'}
        {published && ' · 확정본 v' + published + ' 읽기 전용'}
        {canvas && ' · 캔버스는 읽기만 가능'}
      </div>
      <section ref={log} role="log">
        {!t.messages.length && (
          <div className="ais-empty">
            <h3>어떤 내용을 살펴볼까요?</h3>
            <p>
              관련 기획서를 찾거나 이전 버전과 비교해 보세요. 열린 문장에서 고칠 부분을 짚어 주셔도 됩니다.
            </p>
            <small>지난 대화는 이 PC에 계정별로 보관합니다.</small>
          </div>
        )}
        {t.messages.map((m, i) => (
          <article key={i} className={m.user ? 'ais-me' : 'ais-them'}>
            {m.user ? (
              m.text
            ) : (
              <>
                <strong>{companies[p]}</strong>
                {!!m.reads.length && (
                  <details>
                    <summary>참고한 기획서 · {m.reads.length}</summary>
                    {m.reads.map((n) => (
                      <div key={n}>{n}</div>
                    ))}
                  </details>
                )}
                <Markdown text={m.text} />
                {m.change && (
                  <div className="ais-change">
                    <details open>
                      <summary>
                        바뀐 점 보기 · r{m.change.base} → r{m.change.rev}
                      </summary>
                      {m.change.changes.map((d, j) => (
                        <div key={j}>
                          <small>{d.label}</small>
                          {d.before && <del>{d.before}</del>}
                          {d.after && <ins>{d.after}</ins>}
                        </div>
                      ))}
                    </details>
                    <Link to={'/docs/' + m.change.id}>원본 보기</Link>{' '}
                    <button
                      disabled={!!t.job || m.undone || !canEdit || !!t.readOnly}
                      onClick={() => void undo(t, m)}
                    >
                      {m.undone ? '되돌림' : '되돌리기'}
                    </button>
                  </div>
                )}
              </>
            )}
          </article>
        ))}
        {t.work && <p role="status">{t.work}…</p>}
        {t.error && (
          <div role="alert">
            {t.error}{' '}
            <Link to="/settings?c=ai" onClick={() => notify({ open: false })}>
              AI 연결 설정
            </Link>
          </div>
        )}
      </section>
      {deleting === t.key && !t.job ? (
        <div className="ais-share">
          <p>이 PC에서 이 대화를 지울까요? 저장된 팀 초안은 남습니다.</p>
          <button onClick={() => setDeleting('')}>취소</button>{' '}
          <button
            className="ais-send"
            onClick={() => {
              setDeleting('');
              void forget(t).catch(() => {
                t.error = '대화를 지우지 못했습니다.';
                notify();
              });
            }}
          >
            지우기
          </button>
        </div>
      ) : t.pending ? (
        <div className="ais-share">
          <b>
            {t.pending.reason
              ? '삭제 확인'
              : t.pending.doc
                ? '다른 기획서 수정 허용'
                : companies[p] + '와 기획서 공유'}
          </b>
          <p>
            {t.pending.reason ||
              (t.pending.doc
                ? t.pending.doc + ' 문서의 팀 초안을 이 대화에서 수정하도록 허용할까요?'
                : '질문과 저장 전 원고, 내가 볼 수 있는 모든 팀 기획서와 이전 버전이 이 회사로 전송될 수 있습니다. 설정에서 끌 수 있습니다.')}
          </p>
          {!t.pending.reason && !t.pending.doc && p === 'claude' && (
            <p>조직에서 Anthropic 상업 이용약관에 동의했을 때만 사용하세요.</p>
          )}
          <button onClick={() => t.pending?.decide(false)}>취소</button>{' '}
          <button className="ais-send" onClick={() => t.pending?.decide(true)}>
            {t.pending.reason ? '삭제 허용' : t.pending.doc ? '수정 허용' : '동의하고 시작'}
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!t.job && t.draft.trim())
              void send(t, t.draft.trim(), doc, false, !!canEdit && !canvas, undefined, published).catch(
                () => {},
              );
          }}
        >
          <textarea
            aria-label="채팅 메시지"
            maxLength={12000}
            rows={3}
            value={t.draft}
            onChange={(e) => {
              t.draft = e.target.value;
              notify();
            }}
            placeholder="질문하거나 고칠 내용을 알려 주세요"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div>
            <small>
              {canEdit && !t.readOnly && !published && !canvas
                ? '수정 시 저장 전 글도 팀 초안에 저장됩니다.'
                : 'Shift + Enter로 줄바꿈'}
            </small>
            {t.job ? (
              <button type="button" onClick={() => stop(t)}>
                중지
              </button>
            ) : (
              <button className="ais-send" disabled={!t.draft.trim()}>
                보내기 ↑
              </button>
            )}
          </div>
        </form>
      )}
    </aside>
  );
}
