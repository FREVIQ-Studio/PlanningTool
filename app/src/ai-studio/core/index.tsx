import {notify as chatNotify} from './chat';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useBlocker, useNavigate, useParams } from 'react-router';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { unsavedEdits } from '../../lib/unsaved';
import { createPortal } from 'react-dom';
import { useAuth } from '../../auth/AuthProvider';
import { useAsk, useToast } from '../../components/ui';
import {
  labels,
  move,
  restore,
  reference,
  zones,
  type Zone,
  type Panel,
  type Source,
  type StudioContext,
} from './model';
import { SourcePane } from './SourcePane';
import { Assistant, names, useProvider } from './provider';
import './studio.css';

type Tool = { mount(host: HTMLElement, ctx: StudioContext): () => void };
const modules = import.meta.glob<Tool>('../{search,knowledge,story}/index.{ts,tsx}');
const loader = (id: Panel) => modules['../' + id + '/index.ts'] ?? modules['../' + id + '/index.tsx'];
const panels = (Object.keys(labels) as Panel[]).filter(
  (id) => id === 'source' || id === 'assistant' || loader(id),
);
const caption = { left: '왼쪽', right: '오른쪽', bottom: '하단' };

function ToolPane({ id, ctx }: { id: Panel; ctx: StudioContext }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current!;
    let disposed = false,
      cleanup: (() => void) | undefined;
    loader(id)()
      .then((mod) => {
        if (!disposed)
          cleanup = mod.mount(host, {
            ...ctx,
            get canEdit() {
              return ctx.canEdit;
            },
            get providerLabel() {
              return ctx.providerLabel;
            },
            get aiTarget() {
              return ctx.aiTarget;
            },
            openSource: (ref) => ctx.openSource(reference(id, ref)),
          });
      })
      .catch(() => {
        if (!disposed) host.textContent = '도구를 열 수 없습니다.';
      });
    return () => {
      disposed = true;
      if (cleanup) queueMicrotask(cleanup);
    };
  }, [id, ctx]);
  return <div className="ais-tool" ref={ref} />;
}

const windowAction = (panel: Panel, action: string) => invoke<boolean>('studio_window', { panel, action });

export function Studio({ detached = false }: { detached?: boolean }) {
  const { panel } = useParams();
  const navigate = useNavigate();
  const single = detached && panels.find((id) => id === panel);
  const { profile, canEdit, offline, session } = useAuth();
  const toast = useToast();
  const ask = useAsk();
  const prefix = 'folio.studio.1.' + profile!.id;
  const key = prefix + '.layout';
  const { generate, provider, select, dialog, label } = useProvider();
  const [layout, set] = useState(() => {
    const initial = restore(panels, localStorage.getItem(key));
    if (import.meta.env.MODE === 'studio-trial') {
      const zone = zones.find((z) => initial.tabs[z].includes('search'));
      if (zone) initial.active[zone] = 'search';
    }
    return initial;
  });
  const [floating, float] = useState<Panel[]>([]);
  const [source, open] = useState<Source>({
    docId: import.meta.env.MODE === 'studio-trial' ? '1' : '',
  });
  const [dragging, drag] = useState<Panel | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const remoteDirty = useRef(new Set<Panel>());
  const settings = useRef({ canEdit, label });
  settings.current = {
    canEdit,
    label: session && !offline && profile?.role !== 'ai_drafter' ? label : undefined,
  };
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname &&
      (unsavedEdits().length > 0 || remoteDirty.current.size > 0),
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (remoteDirty.current.size) {
      toast('분리 창에 저장하지 않은 변경이 있습니다. 먼저 저장하거나 해당 창을 닫으세요.', 'err');
      blocker.reset();
    } else if (window.confirm('저장하지 않은 변경을 버리고 스튜디오에서 나갈까요?')) blocker.proceed();
    else blocker.reset();
  }, [blocker, toast]);
  useEffect(() => {
    if (single !== 'story' && single !== 'knowledge') return;
    const stop = getCurrentWindow().onCloseRequested((e) => {
      if (unsavedEdits().length && !window.confirm('저장하지 않은 변경을 버리고 창을 닫을까요?'))
        e.preventDefault();
      else channel.current?.postMessage({ dirty: false, panel: single });
    });
    return () => {
      void stop.then((remove) => remove());
    };
  }, [single]);
  useEffect(() => {
    window.dispatchEvent(new Event('folio:studio-settings'));
  }, [provider, label, canEdit, offline, session]);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  useEffect(()=>{
    chatNotify({source:Number(source.docId.replace(/^DOC-/i,''))||undefined});
    return ()=>chatNotify({source:undefined});
  },[source.docId]);
  function focus(id: Panel) {
    set((old) => {
      const zone = zones.find((z) => old.tabs[z].includes(id))!;
      return { ...old, active: { ...old.active, [zone]: id } };
    });
  }
  const ctx = useMemo<StudioContext>(
    () => ({
      generate,
      chat: true,
      get providerLabel() {
        return settings.current.label;
      },
      get aiTarget() {
        return settings.current.label;
      },
      get canEdit() {
        return settings.current.canEdit;
      },
      reportDirty(dirty) {
        if (single) channel.current?.postMessage({ panel: single, dirty });
      },
      notify: (message) => toast(message),
      openSource(ref) {
        open(ref);
        focus('source');
        channel.current?.postMessage({ ref });
      },
    }),
    [generate, toast, single],
  );

  useEffect(() => {
    const bus = (channel.current = new BroadcastChannel(prefix));
    bus.onmessage = ({ data }) => {
      if (
        !detached &&
        typeof data?.path === 'string' &&
        (data.path === '/settings?c=ai' || /^\/(builds|issues)\/[1-9]\d*$/.test(data.path))
      ) {
        void navigate(data.path);
      }
      if (!detached && panels.includes(data?.panel) && typeof data.dirty === 'boolean') {
        if (data.dirty) remoteDirty.current.add(data.panel);
        else remoteDirty.current.delete(data.panel);
      }
      if (data?.ref && typeof data.ref.docId === 'string') {
        open(data.ref);
        focus('source');
      }
      if (!detached && data?.ready === 'source') bus.postMessage({ ref: sourceRef.current });
      if (data?.provider && ['none', 'local', 'codex', 'claude', 'gemini'].includes(data.provider))
        select(data.provider);
    };
    if (single) bus.postMessage({ ready: single });
    return () => {
      channel.current = null;
      bus.close();
    };
  }, [prefix, single, detached, navigate]);
  useEffect(() => {
    if (!detached) {
      localStorage.setItem(key, JSON.stringify(layout));
    }
  }, [key, layout, detached]);

  useEffect(() => {
    if (detached || !floating.length) return;
    const timer = setInterval(() => {
      for (const id of floating)
        void windowAction(id, 'status')
          .then((exists) => {
            if (!exists) {
              remoteDirty.current.delete(id);
              owned.current.delete(id);
              float((old) => old.filter((p) => p !== id));
            }
          })
          .catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [floating, detached]);

  const owned = useRef(new Set<Panel>());
  useEffect(
    () => () => {
      for (const id of owned.current) void windowAction(id, 'close').catch(() => {});
      owned.current.clear();
    },
    [],
  );
  async function toggle(id: Panel, close: boolean) {
    try {
      const exists = await windowAction(id, close ? 'close' : 'open');
      if (exists) owned.current.add(id);
      else owned.current.delete(id);
      float((old) => (exists ? [...new Set([...old, id])] : old.filter((p) => p !== id)));
    } catch {
      toast('데스크톱 앱에서 창을 열거나 닫을 수 있습니다.', 'err');
    }
  }
  async function changeWindow(id: Panel, close: boolean) {
    if (remoteDirty.current.has(id) || ((id === 'story' || id === 'knowledge') && unsavedEdits().length)) {
      toast('저장하지 않은 변경이 있습니다. 먼저 저장하거나 편집을 취소하세요.', 'err');
      return;
    }
    if (
      id !== 'source' &&
      !(await ask({
        title: close ? '패널을 다시 붙일까요?' : '패널을 새 창에서 열까요?',
        message:
          '창을 옮기거나 스튜디오를 떠나면 패널이 다시 열립니다. 작성 중인 내용과 응답을 먼저 저장하세요.',
        confirm: close ? '다시 붙이기' : '창 분리',
      }))
    )
      return;
    await toggle(id, close);
  }

  const slots = useRef<Partial<Record<Zone, HTMLDivElement | null>>>({});
  const [hosts] = useState(() => new Map(panels.map((id) => [id, document.createElement('div')])));
  const active = zones.map((z) => layout.active[z]);
  const visible = (id: Panel) => (detached ? id === single : active.includes(id) && !floating.includes(id));
  const [visited, visit] = useState(() => panels.filter(visible));
  useLayoutEffect(() => {
    const next = panels.filter((id) => visible(id) && !visited.includes(id));
    if (next.length) visit([...visited, ...next]);
    for (const [id, host] of hosts) {
      host.className = 'ais-content';
      host.hidden = !visible(id);
      const zone = zones.find((z) => layout.tabs[z].includes(id))!;
      const slot = slots.current[detached ? 'left' : zone];
      if (slot && host.parentNode !== slot) slot.append(host);
    }
  });
  function resize(e: PointerEvent<HTMLDivElement>, vertical: boolean) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const rect = board.current!.getBoundingClientRect();
    const ratio = vertical ? (e.clientX - rect.left) / rect.width : (e.clientY - rect.top) / rect.height;
    set((old) => ({
      ...old,
      [vertical ? 'width' : 'height']: Math.max(20, Math.min(80, ratio * 100)),
    }));
  }
  function splitter(vertical: boolean) {
    return (
      <div
        className={vertical ? 'ais-v' : 'ais-h'}
        role="separator"
        aria-orientation={vertical ? 'vertical' : 'horizontal'}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => resize(e, vertical)}
      />
    );
  }
  function pane(zone: Zone) {
    const selected = layout.active[zone];
    const pop = selected && floating.includes(selected);
    return (
      <section
        className="ais-pane"
        onDragOver={(e) => {
          if (dragging) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!dragging) return;
          e.preventDefault();
          const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-ais-tab]');
          set(move(layout, dragging, zone, tab?.dataset.aisTab as Panel | undefined));
          drag(null);
        }}
      >
        <div className="ais-strip">
          <div className="ais-tabs">
            {layout.tabs[zone].map((id) => (
              <button
                key={id}
                data-ais-tab={id}
                draggable
                aria-pressed={selected === id}
                onClick={() => focus(id)}
                onDragStart={(e) => {
                  drag(id);
                  e.dataTransfer.setData('application/x-folio-panel', id);
                }}
                onDragEnd={() => drag(null)}
              >
                {labels[id]}
                {floating.includes(id) ? ' ↗' : ''}
              </button>
            ))}
            {!selected && <span>{caption[zone]}에 탭 놓기</span>}
          </div>
          {selected && (
            <>
              <select
                aria-label="탭 위치"
                value={zone}
                onChange={(e) => set(move(layout, selected, e.target.value as Zone))}
              >
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {caption[z]}
                  </option>
                ))}
              </select>
              <button onClick={() => changeWindow(selected, !!pop)}>{pop ? '다시 붙이기' : '창 분리'}</button>
            </>
          )}
        </div>
        {pop && <p>별도 창에서 사용 중입니다.</p>}
        <div
          className="ais-slot"
          ref={(el) => {
            slots.current[zone] = el;
          }}
        />
      </section>
    );
  }
  const top = !!(layout.tabs.left.length + layout.tabs.right.length);
  const both = !!(layout.tabs.left.length && layout.tabs.right.length);
  const bottom = !!layout.tabs.bottom.length;
  if (detached && !single) return <p>등록되지 않은 패널입니다.</p>;
  return (
    <div
      className={'ais' + (single ? ' ais-window' : '')}
      onClickCapture={(event) => {
        const hash = (event.target as Element).closest('a')?.hash;
        if (!hash || !/^#\/(builds|issues)\/[1-9]\d*$/.test(hash)) return;
        event.preventDefault();
        if (detached) channel.current?.postMessage({ path: hash.slice(1) });
        else if (import.meta.env.MODE === 'studio-trial') toast('체험판에서는 샘플 문서만 열 수 있습니다.');
        else void navigate(hash.slice(1));
      }}
    >
      <div className="ais-row">
        <strong>{single ? labels[single] : 'AI 스튜디오'}</strong>
        <span>{provider === 'local' ? label : names[provider]}</span>
        {import.meta.env.MODE !== 'studio-trial' && import.meta.env.VITE_APP_LOCAL_AI !== '1' && (
          <button
            onClick={() =>
              detached
                ? channel.current?.postMessage({ path: '/settings?c=ai' })
                : void navigate('/settings?c=ai')
            }
          >
            AI 연결 설정
          </button>
        )}
        {single ? (
          <button onClick={() => changeWindow(single, true)}>다시 붙이기</button>
        ) : (
          <>
            <button onClick={() => focus('assistant')}>AI 연결</button>
            <button
              onClick={async () => {
                if (remoteDirty.current.size) {
                  toast('분리 창의 변경을 먼저 저장하세요.', 'err');
                  return;
                }
                if (
                  floating.length &&
                  !(await ask({
                    title: '배치를 초기화할까요?',
                    message: '분리된 창이 닫히며 저장하지 않은 내용은 사라집니다.',
                    confirm: '초기화',
                  }))
                )
                  return;
                for (const id of floating) void toggle(id, true);
                set(restore(panels));
              }}
            >
              배치 초기화
            </button>
          </>
        )}
      </div>
      {single ? (
        <div
          className="ais-slot"
          ref={(el) => {
            slots.current.left = el;
          }}
        />
      ) : (
        <div
          ref={board}
          className="ais-board"
          style={{
            gridTemplateRows:
              top && bottom ? layout.height + '% 6px 1fr' : bottom ? '36px 0 1fr' : '1fr 0 36px',
          }}
        >
          <div
            className="ais-top"
            style={{
              gridTemplateColumns: both
                ? layout.width + '% 6px 1fr'
                : layout.tabs.left.length
                  ? '1fr 0 130px'
                  : '130px 0 1fr',
            }}
          >
            {pane('left')}
            {splitter(true)}
            {pane('right')}
          </div>
          {splitter(false)}
          {pane('bottom')}
        </div>
      )}
      {visited.map((id) =>
        floating.includes(id)
          ? null
          : createPortal(
              id === 'source' ? (
                <SourcePane
                  source={source}
                  open={(s) => {
                    open(s);
                    channel.current?.postMessage({ ref: s });
                  }}
                />
              ) : id === 'assistant' ? (
                <Assistant
                  ctx={ctx}
                  source={source}
                  provider={provider}
                  select={(p) => {
                    select(p);
                    channel.current?.postMessage({ provider: p });
                  }}
                />
              ) : (
                <ToolPane id={id} ctx={ctx} />
              ),
              hosts.get(id)!,
              id,
            ),
      )}
      {dialog}
    </div>
  );
}
