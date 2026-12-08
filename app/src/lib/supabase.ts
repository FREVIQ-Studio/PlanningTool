import { createClient } from '@supabase/supabase-js';
import { secureStorage } from './native';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const configMissing = !url || !key;

export const supabase = createClient(url ?? 'http://invalid.local', key ?? 'missing', {
  auth: {
    storage: secureStorage,
    storageKey: 'planningtool-session',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});
