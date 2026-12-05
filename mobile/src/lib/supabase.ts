import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';

import { apiUrl, supabaseAnonKey, supabaseUrl } from '@/config';

import { createApi } from './api';

// shortcut: session tokens sit in AsyncStorage (unencrypted, app-sandboxed); move to a Keychain-backed store if the app ever holds sensitive personal data.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
});

// Tokens are only refreshed while the app is in the foreground.
AppState.addEventListener('change', (state) => {
  if (state === 'active') supabase.auth.startAutoRefresh();
  else supabase.auth.stopAutoRefresh();
});

/** Calls the Stepover backend as the current player. */
export const api = createApi(apiUrl, async () => (await supabase.auth.getSession()).data.session?.access_token ?? null);
