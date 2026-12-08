import { createClient } from '@supabase/supabase-js';
import { secureStorage } from './native';
import { projectUrl as url } from './project';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const configMissing = !url || !key;
export const sessionStorageKey = 'planningtool-session';

export const supabase = createClient(url ?? 'http://invalid.local', key ?? 'missing', {
  auth: {
    storage: secureStorage,
    storageKey: sessionStorageKey,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});
