// 메신저 연결 제공자 (설계 4.6, 5.5, 8.1). Layout에 붙어 어느 화면에서도 이벤트·알림·배지를 받는다.
// - app_meta.features.messenger와 messenger_endpoint가 있어야 켠다. 두 값은 이 PC에 기억해 Supabase 없이 켜도 붙는다.
// - Supabase에 닿지 않으면 Rust가 기억한 연결 정보와 저장된 세션으로 붙는다(재확인 기한 안).
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { supabase } from '../lib/supabase';
import { isTauri } from '../lib/native';
import { useToast } from '../components/ui';
import { ChatController, type TicketPair } from './controller';
import { MessengerEndpoint, TicketFunctionResponse } from './protocol';
import { badgeCount, emptyData, type ChatData } from './store';
import { chat, errorText } from './transport';
import { setActiveController } from './session';
import { dueUnmutes, readChatNotify, setMuteUntil, useChatNotify } from './notifyPrefs';
import { CallHost } from './CallHost';
import { MessageIssueHost } from './MessageIssue';

const Ctx = createContext<ChatController | null>(null);

const enabledKey = (uid: string) => `folio.chat.enabled.${uid}`;
export { TOASTS_KEY } from './notifyPrefs';

/** app_meta.features.messenger + messenger_endpoint. Supabase에 닿지 않으면 이 PC에 기억한 값 */
export function useMessengerEnabled(): { enabled: boolean; endpoint: MessengerEndpoint | null } {
  const { meta, profile } = useAuth();
  const uid = profile?.id;
  const raw = (meta as (typeof meta & { messenger_endpoint?: unknown }) | null)?.messenger_endpoint;
  const parsed = useMemo(() => {
    const r = MessengerEndpoint.safeParse(raw);
    return r.success ? r.data : null;
  }, [raw]);
  if (!uid) return { enabled: false, endpoint: null };
  if (meta) {
    const on = !!meta.features?.messenger && !!parsed;
    try { localStorage.setItem(enabledKey(uid), on ? '1' : '0'); } catch { /* 기억하지 못해도 동작 */ }
    return { enabled: on, endpoint: parsed };
  }
  let remembered = false;
  try { remembered = localStorage.getItem(enabledKey(uid)) === '1'; } catch { /* 없음 */ }
  return { enabled: remembered, endpoint: null };
}

export async function fetchTicket(): Promise<TicketPair> {
  const { data, error } = await supabase.functions.invoke('messenger-ticket', { body: {} });
  if (error) throw new Error(`메신저 티켓을 받지 못했습니다: ${error.message ?? error}`);
  const r = TicketFunctionResponse.safeParse(data);
  if (!r.success) throw new Error('메신저 티켓 응답 형식이 틀립니다.');
  return r.data;
}

export { messengerSignOut, pushDirectory } from './session';

export function ChatProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const toast = useToast();
  const { enabled, endpoint } = useMessengerEnabled();
  const [ctl, setCtl] = useState<ChatController | null>(null);
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const uid = profile?.id;
  const epKey = endpoint ? JSON.stringify([endpoint.urls, endpoint.tls]) : '';

  useEffect(() => {
    if (!enabled || !uid || !isTauri) return;
    const c = new ChatController({ userId: uid, getTicket: fetchTicket, notify: (t, tone) => toastRef.current(t, tone === 'err' ? 'err' : 'ok') });
    setActiveController(c);
    setCtl(c);
    let gone = false;
    void (async () => {
      if (endpoint) {
        const r = await chat.setEndpoint(endpoint);
        if (r.changed) toastRef.current('메신저 서버 주소가 바뀌었습니다.');
      }
      await chat.setToasts(readChatNotify(uid));
      if (!gone) await c.start();
    })().catch((e) => {
      if (!gone) c.store.update((d) => ({ ...d, status: { state: 'stopped', detail: errorText(e) } }));
    });
    return () => {
      gone = true;
      setActiveController(null, c);
      c.dispose();
      setCtl(null);
    };
    // endpoint 객체는 epKey로 비교한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, uid, epKey]);

  // 메신저 알림 전체 켜기·끄기(0.6.2): 바뀌면 Rust 토스트에도 바로 알린다
  const notifyOn = useChatNotify(uid);
  useEffect(() => {
    if (ctl) void chat.setToasts(notifyOn).catch(() => {});
  }, [ctl, notifyOn]);

  // 기한 있는 채널 음소거(0.6.2): 기한이 지나면 음소거를 푼다. 앱이 꺼져 있던 동안 지난 것은 다음 확인 때 푼다
  useEffect(() => {
    if (!ctl || !uid) return;
    const busy = new Set<number>();
    const tick = () => {
      if (!ctl.store.get().synced) return;
      for (const id of dueUnmutes(uid, Date.now(), ctl.store.get().channels)) {
        if (busy.has(id)) continue;
        busy.add(id);
        void ctl.setChannelPrefs(id, { muted: false }).then(() => setMuteUntil(uid, id, null)).catch(() => {}).finally(() => busy.delete(id));
      }
    };
    const first = setTimeout(tick, 3_000);
    const timer = setInterval(tick, 30_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [ctl, uid]);

  // 네트워크 복구·창 활성화 때는 바로 다시 붙는다(설계 7.5)
  useEffect(() => {
    if (!ctl) return;
    const poke = () => ctl.poke();
    window.addEventListener('online', poke);
    window.addEventListener('focus', poke);
    return () => { window.removeEventListener('online', poke); window.removeEventListener('focus', poke); };
  }, [ctl]);

  // DM 통화·통화 창(0.7.1): 어느 화면에 있어도 전화를 받는다
  return <Ctx.Provider value={ctl}>{children}{ctl && <><CallHost ctl={ctl} /><MessageIssueHost ctl={ctl} /></>}</Ctx.Provider>;
}

export function useChatController(): ChatController | null {
  return useContext(Ctx);
}

const EMPTY = emptyData();
const noop = () => () => {};
/** 메신저 상태 전체(불변 객체). 켜져 있지 않으면 빈 상태 */
export function useChatData(): ChatData {
  const c = useContext(Ctx);
  return useSyncExternalStore(c ? c.store.subscribe : noop, c ? c.store.get : () => EMPTY);
}

/** 탭·작업 표시줄 배지에 더할 수: 멘션·DM 안 읽은 수 */
export function useChatBadge(): number {
  return badgeCount(useChatData());
}
