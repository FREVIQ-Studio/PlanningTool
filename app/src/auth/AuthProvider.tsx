import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, sessionStorageKey } from '../lib/supabase';
import { rpc, select } from '../lib/api';
import { appVersion, secureStorage } from '../lib/native';
import { clearOfflineUser, isAccessError, isNetworkError, isOffline, onOfflineRevoked, onOfflineState, rememberOfflineProfile, restoreOfflineProfile, setOfflineUser } from '../lib/offline';
import { messengerSignOut } from '../chat/session';
import { compareVersion } from '../lib/format';
import { permissions } from '../lib/perm';
import type { AppMeta, MyProfile, Role, SyncState } from '../lib/types';
import { useSyncPoll } from '../lib/sync';

interface AuthState {
  ready: boolean;
  session: Session | null;
  profile: MyProfile | null;
  profileError: unknown;
  meta: AppMeta | null;
  sync: SyncState | null;
  version: string;
  outdated: boolean;
  offline: boolean;
  isAdmin: boolean;
  isAdminRole: boolean;
  canEdit: boolean;
  canParticipate: boolean;
  isAi: boolean;
  hasRole: (min: Role) => boolean;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [cold, setCold] = useState<MyProfile | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [version, setVersion] = useState('0.0.0');
  const active = useRef<string | null>(null);
  const offline = useSyncExternalStore(onOfflineState, isOffline);
  const uid = session?.user.id ?? cold?.id ?? null;

  useEffect(() => {
    let gone = false;
    let authEvent = false;
    let revoked = false;
    let usingColdProfile = false;
    const adopt = (s: Session | null) => {
      usingColdProfile = false;
      const next = s?.user.id ?? null;
      if (active.current !== next) {
        if (active.current) qc.clear();
        active.current = next;
        setOfflineUser(next);
      }
      setSession(s);
      setCold(null);
      setSessionReady(true);
    };
    void appVersion().then(setVersion).catch(() => {});
    const restore = async () => {
      const { data, error } = await supabase.auth.getSession();
      if (gone || authEvent) return;
      if (!data.session && isNetworkError(error)) {
        const cached = await restoreOfflineProfile().catch(() => null);
        if (gone || authEvent) return;
        if (cached) {
          usingColdProfile = true;
          active.current = cached.value.id;
          setCold(cached.value);
          setSessionReady(true);
          return;
        }
      }
      adopt(data.session);
    };
    void restore().catch(() => { if (!gone && !authEvent) adopt(null); });
    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (event === 'INITIAL_SESSION' || (revoked && event !== 'SIGNED_IN')) return;
      authEvent = true;
      if (event === 'SIGNED_IN') revoked = false;
      if (event === 'SIGNED_OUT' && active.current) void clearOfflineUser(active.current);
      adopt(next);
    });
    const off = onOfflineRevoked((id) => {
      if (id !== active.current) return;
      authEvent = true;
      revoked = true;
      void messengerSignOut().catch(() => {});
      adopt(null);
      void secureStorage.removeItem(sessionStorageKey).catch(() => {});
    });
    const reconnect = () => { if (usingColdProfile) void restore(); };
    const reconnectTimer = window.setInterval(reconnect, 60_000);
    window.addEventListener('online', reconnect);
    return () => {
      gone = true;
      off();
      sub.subscription.unsubscribe();
      window.removeEventListener('online', reconnect);
      window.clearInterval(reconnectTimer);
    };
  }, [qc]);

  const profileQ = useQuery({
    queryKey: ['me', uid],
    enabled: !!session,
    networkMode: 'always',
    queryFn: async () => {
      const id = session!.user.id;
      try {
        const profile = (await rpc<MyProfile[]>('get_my_profile'))[0] ?? null;
        if (active.current !== id) return null;
        if (!profile || profile.status !== 'active' || profile.must_change_password) {
          qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
          await clearOfflineUser(id, !profile);
        } else {
          setOfflineUser(id);
          await rememberOfflineProfile(profile).catch(() => {});
        }
        return profile;
      } catch (error) {
        if (active.current !== id) throw error;
        if (isAccessError(error)) await clearOfflineUser(id, true);
        if (isNetworkError(error)) {
          const hit = await restoreOfflineProfile(id).catch(() => null);
          if (hit) return hit.value;
        }
        throw error;
      }
    },
  });
  const profile = cold ?? profileQ.data ?? null;
  const authorized = !!session && profile?.status === 'active' && !profile.must_change_password;
  const metaQ = useQuery({
    queryKey: ['app_meta', uid],
    enabled: authorized,
    queryFn: () => select<AppMeta>((s) => s.from('app_meta').select('*').single()),
  });
  const sync = useSyncPoll(uid, authorized);
  const meta = metaQ.data ?? null;
  const outdated = !!meta && compareVersion(version, meta.min_app_version) < 0;
  const perm = useMemo(() => permissions(profile, outdated || offline || sync?.usage_level === 'danger' && profile?.role !== 'admin'),
    [profile, outdated, offline, sync?.usage_level]);
  const signOut = useCallback(async () => {
    const id = active.current;
    active.current = null;
    // 메신저 세션도 끝낸다(설계 5.5). 서버에 닿지 않아도 이 PC의 토큰과 캐시는 지운다
    await messengerSignOut().catch(() => {});
    if (id) await clearOfflineUser(id);
    try { await supabase.auth.signOut({ scope: 'local' }); }
    finally {
      await secureStorage.removeItem(sessionStorageKey).catch(() => {});
      setSession(null);
      setCold(null);
      qc.clear();
    }
  }, [qc]);

  return <Ctx.Provider value={{
    ready: sessionReady && (!session || !profileQ.isLoading), session, profile, profileError: profileQ.error,
    meta, sync, version, outdated, offline,
    isAdmin: perm.isAdmin, isAdminRole: perm.isAdminRole && !offline,
    canEdit: perm.canEdit, canParticipate: perm.canParticipate, isAi: perm.isAi, hasRole: perm.hasRole,
    refreshProfile: async () => { await profileQ.refetch(); }, signOut,
  }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const value = useContext(Ctx);
  if (!value) throw new Error('AuthProvider 밖에서 useAuth 사용');
  return value;
}
