import type { Session } from '@supabase/supabase-js';
import { createContext, use, useEffect, useState, type ReactNode } from 'react';

import { supabase } from './supabase';

type SessionState = { session: Session | null; error: string | null; retry: () => void };

const SessionContext = createContext<SessionState>({ session: null, error: null, retry: () => {} });

export const useSession = () => use(SessionContext);

/** Restores the saved session, or starts a Guest session when there is none. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      // Signing out, or a session that can no longer be refreshed, drops the player back to a new Guest.
      if (event === 'SIGNED_OUT') setAttempt((n) => n + 1);
    });

    supabase.auth.getSession().then(async ({ data: { session: saved } }) => {
      if (saved) return;
      const { error: signInError } = await supabase.auth.signInAnonymously();
      setError(signInError?.message ?? null);
    });

    return () => data.subscription.unsubscribe();
  }, [attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  return <SessionContext value={{ session, error, retry }}>{children}</SessionContext>;
}
