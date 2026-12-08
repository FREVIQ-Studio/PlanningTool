import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { rpc, select } from '../lib/api';
import { appVersion, attachmentCache } from '../lib/native';
import { compareVersion } from '../lib/format';
import type { AppMeta, MyProfile, Role } from '../lib/types';

interface AuthState {
  ready: boolean;
  session: Session | null;
  profile: MyProfile | null;
  meta: AppMeta | null;
  version: string;
  outdated: boolean;
  isAdmin: boolean;
  canEdit: boolean;
  hasRole: (min: Role) => boolean;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 };

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [version, setVersion] = useState('0.0.0');

  useEffect(() => {
    appVersion().then(setVersion).catch(() => {});
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setSessionReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      setSessionReady(true);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  const uid = session?.user.id ?? null;
  const profileQ = useQuery({
    queryKey: ['me', uid],
    enabled: !!uid,
    queryFn: async () => (await rpc<MyProfile[]>('get_my_profile'))[0] ?? null,
    refetchInterval: 120_000,
  });
  const profile = profileQ.data ?? null;
  const metaQ = useQuery({
    queryKey: ['app_meta', uid],
    enabled: !!uid && profile?.status === 'active',
    queryFn: () => select<AppMeta>((s) => s.from('app_meta').select('*').single()),
    refetchInterval: 300_000,
  });
  const meta = metaQ.data ?? null;

  const outdated = !!meta && compareVersion(version, meta.min_app_version) < 0;
  const hasRole = useCallback(
    (min: Role) => !!profile && profile.status === 'active' && RANK[profile.role] >= RANK[min],
    [profile],
  );

  const signOut = useCallback(async () => {
    if (uid) await attachmentCache.clear(uid).catch(() => {});
    await supabase.auth.signOut();
    qc.clear();
  }, [uid, qc]);

  const value = useMemo<AuthState>(() => ({
    ready: sessionReady && (!uid || !profileQ.isLoading),
    session,
    profile,
    meta,
    version,
    outdated,
    isAdmin: hasRole('admin'),
    canEdit: hasRole('editor') && !outdated,
    hasRole,
    refreshProfile: async () => { await profileQ.refetch(); },
    signOut,
  }), [sessionReady, uid, profileQ, session, profile, meta, version, outdated, hasRole, signOut]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('AuthProvider 밖에서 useAuth 사용');
  return v;
}
